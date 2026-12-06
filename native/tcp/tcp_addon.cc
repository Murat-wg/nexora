/*
 * Nexora C++ TCP katmanı (Node-API / N-API 8)
 *
 * Tarayıcının ana sürecine gerçek Winsock soketleri sunar. Modül ABI'nin
 * kararlı olduğu Node-API kullandığı için Electron ve Node.js arasında
 * yeniden derleme gerektirmez.
 *
 * JS tarafındaki sözleşme:
 *   const sock = tcp.connect(host, port, timeoutMs, dispatch)
 *   dispatch(event, payload)  // connect | data | close | error
 *   const server = tcp.createServer(dispatch)
 *   dispatch('connection', { handle, remoteAddress, remotePort })
 *   const adopted = tcp.adopt(handle, dispatch)
 *
 * Tüm soket işlemleri ayrı iş parçacıklarında yürür; JS'e yalnızca
 * thread-safe function üzerinden olay iletilir.
 */

#define NAPI_VERSION 8
#include <node_api.h>

#include <winsock2.h>
#include <ws2tcpip.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#pragma comment(lib, "Ws2_32.lib")

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

namespace {

constexpr size_t RECV_CHUNK = 64 * 1024;
constexpr int DEFAULT_CONNECT_TIMEOUT = 15000;

struct TcpSocket {
  napi_env env = nullptr;
  napi_threadsafe_function tsfn = nullptr;
  napi_ref self_ref = nullptr;
  std::atomic<SOCKET> fd{INVALID_SOCKET};
  std::thread connector;
  std::thread reader;
  std::thread writer;
  std::mutex mutex;
  std::condition_variable cv;
  std::deque<std::string> queue;
  std::atomic<bool> closing{false};
  std::atomic<bool> paused{false};
  std::atomic<bool> started{false};
};

struct TcpServer {
  napi_env env = nullptr;
  napi_threadsafe_function tsfn = nullptr;
  napi_ref self_ref = nullptr;
  std::atomic<SOCKET> fd{INVALID_SOCKET};
  std::thread acceptor;
  std::atomic<bool> closing{false};
};

struct EmitPayload {
  std::string event;
  std::string text;
  std::string remoteAddress;
  int remotePort = 0;
  unsigned long long handle = 0;
  std::string data;
};

void CallJs(napi_env env, napi_value cb, void* /*context*/, void* raw) {
  EmitPayload* payload = static_cast<EmitPayload*>(raw);
  if (payload == nullptr) return;
  if (env == nullptr) {
    delete payload;
    return;
  }
  napi_handle_scope scope = nullptr;
  if (napi_open_handle_scope(env, &scope) != napi_ok) {
    delete payload;
    return;
  }

  napi_value global = nullptr;
  napi_get_global(env, &global);

  napi_value argv[2];
  napi_create_string_utf8(env, payload->event.c_str(), NAPI_AUTO_LENGTH, &argv[0]);

  if (payload->event == "data") {
    void* copy = nullptr;
    napi_create_buffer_copy(env, payload->data.size(), payload->data.data(), &copy, &argv[1]);
  } else if (payload->event == "connection") {
    napi_value info = nullptr;
    napi_create_object(env, &info);
    napi_value value = nullptr;
    napi_create_double(env, static_cast<double>(payload->handle), &value);
    napi_set_named_property(env, info, "handle", value);
    napi_create_string_utf8(env, payload->remoteAddress.c_str(), NAPI_AUTO_LENGTH, &value);
    napi_set_named_property(env, info, "remoteAddress", value);
    napi_create_int32(env, payload->remotePort, &value);
    napi_set_named_property(env, info, "remotePort", value);
    argv[1] = info;
  } else {
    napi_create_string_utf8(env, payload->text.c_str(), NAPI_AUTO_LENGTH, &argv[1]);
  }

  napi_value result = nullptr;
  napi_call_function(env, global, cb, 2, argv, &result);

  bool pending = false;
  napi_is_exception_pending(env, &pending);
  if (pending) {
    napi_value ignored = nullptr;
    napi_get_and_clear_last_exception(env, &ignored);
  }

  napi_close_handle_scope(env, scope);
  delete payload;
}

void Emit(TcpSocket* sock, EmitPayload* payload) {
  if (sock == nullptr || sock->tsfn == nullptr) {
    delete payload;
    return;
  }
  napi_status status = napi_call_threadsafe_function(sock->tsfn, payload, napi_tsfn_nonblocking);
  if (status != napi_ok) delete payload;
}

void EmitServer(TcpServer* server, EmitPayload* payload) {
  if (server == nullptr || server->tsfn == nullptr) {
    delete payload;
    return;
  }
  napi_status status = napi_call_threadsafe_function(server->tsfn, payload, napi_tsfn_nonblocking);
  if (status != napi_ok) delete payload;
}

void EmitEvent(TcpSocket* sock, const char* event) {
  EmitPayload* payload = new EmitPayload();
  payload->event = event;
  Emit(sock, payload);
}

void EmitError(TcpSocket* sock, const std::string& message) {
  EmitPayload* payload = new EmitPayload();
  payload->event = "error";
  payload->text = message;
  Emit(sock, payload);
}

void CloseFd(TcpSocket* sock) {
  SOCKET fd = sock->fd.exchange(INVALID_SOCKET);
  if (fd != INVALID_SOCKET) {
    shutdown(fd, SD_BOTH);
    closesocket(fd);
  }
}

void MarkClosing(TcpSocket* sock) {
  if (!sock->closing.exchange(true)) {
    SOCKET fd = sock->fd.load();
    if (fd != INVALID_SOCKET) shutdown(fd, SD_BOTH);
  }
  sock->cv.notify_all();
}

void JoinThread(std::thread& thread) {
  if (thread.joinable() && thread.get_id() != std::this_thread::get_id()) thread.join();
}

void JoinSocket(TcpSocket* sock) {
  JoinThread(sock->connector);
  JoinThread(sock->reader);
  JoinThread(sock->writer);
}

void ReleaseRef(TcpSocket* sock) {
  if (sock->self_ref != nullptr && sock->env != nullptr) {
    napi_delete_reference(sock->env, sock->self_ref);
    sock->self_ref = nullptr;
  }
}

void ReaderLoop(TcpSocket* sock) {
  std::vector<char> buffer(RECV_CHUNK);
  for (;;) {
    if (sock->closing.load()) break;
    if (sock->paused.load()) {
      std::unique_lock<std::mutex> lock(sock->mutex);
      sock->cv.wait_for(lock, std::chrono::milliseconds(50), [sock] {
        return sock->closing.load() || !sock->paused.load();
      });
      continue;
    }
    SOCKET fd = sock->fd.load();
    if (fd == INVALID_SOCKET) break;
    int received = recv(fd, buffer.data(), static_cast<int>(buffer.size()), 0);
    if (received > 0) {
      EmitPayload* payload = new EmitPayload();
      payload->event = "data";
      payload->data.assign(buffer.data(), static_cast<size_t>(received));
      Emit(sock, payload);
      continue;
    }
    if (received == 0) {
      EmitEvent(sock, "close");
      break;
    }
    int error = WSAGetLastError();
    if (sock->closing.load()) break;
    EmitError(sock, "recv hatası: " + std::to_string(error));
    break;
  }
  MarkClosing(sock);
  CloseFd(sock);
}

void WriterLoop(TcpSocket* sock) {
  for (;;) {
    std::string chunk;
    {
      std::unique_lock<std::mutex> lock(sock->mutex);
      sock->cv.wait(lock, [sock] {
        return sock->closing.load() || !sock->queue.empty();
      });
      if (sock->queue.empty()) break;
      chunk = std::move(sock->queue.front());
      sock->queue.pop_front();
    }
    const char* cursor = chunk.data();
    size_t remaining = chunk.size();
    while (remaining > 0 && !sock->closing.load()) {
      SOCKET fd = sock->fd.load();
      if (fd == INVALID_SOCKET) break;
      int sent = send(fd, cursor, static_cast<int>(std::min<size_t>(remaining, 1u << 20)), MSG_NOSIGNAL);
      if (sent <= 0) {
        if (!sock->closing.load()) {
          EmitError(sock, "send hatası: " + std::to_string(WSAGetLastError()));
        }
        MarkClosing(sock);
        return;
      }
      cursor += sent;
      remaining -= static_cast<size_t>(sent);
    }
  }
}

void StartThreads(TcpSocket* sock) {
  bool expected = false;
  if (!sock->started.compare_exchange_strong(expected, true)) return;
  if (sock->fd.load() == INVALID_SOCKET) return;
  sock->reader = std::thread(ReaderLoop, sock);
  sock->writer = std::thread(WriterLoop, sock);
}

bool GetBytes(napi_env env, napi_value value, std::string& out) {
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, value, &type) != napi_ok) return false;
  if (type == napi_string) {
    size_t length = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return false;
    out.resize(length);
    size_t written = 0;
    if (length > 0 &&
        napi_get_value_string_utf8(env, value, &out[0], length + 1, &written) != napi_ok) {
      return false;
    }
    return true;
  }
  if (type == napi_object) {
    bool is_buffer = false;
    if (napi_is_buffer(env, value, &is_buffer) == napi_ok && is_buffer) {
      void* data = nullptr;
      size_t length = 0;
      if (napi_get_buffer_info(env, value, &data, &length) != napi_ok) return false;
      out.assign(static_cast<const char*>(data), length);
      return true;
    }
    bool is_typed = false;
    if (napi_is_typedarray(env, value, &is_typed) == napi_ok && is_typed) {
      napi_typedarray_type typed = napi_uint8_array;
      size_t length = 0;
      void* data = nullptr;
      napi_value array_buffer = nullptr;
      size_t offset = 0;
      if (napi_get_typedarray_info(env, value, &typed, &length, &data, &array_buffer, &offset) != napi_ok) {
        return false;
      }
      out.assign(static_cast<const char*>(data), length);
      return true;
    }
  }
  return false;
}

TcpSocket* UnwrapSocket(napi_env env, napi_value self) {
  void* data = nullptr;
  if (napi_unwrap(env, self, &data) != napi_ok || data == nullptr) {
    napi_throw_type_error(env, nullptr, "Geçersiz TCP soketi");
    return nullptr;
  }
  return static_cast<TcpSocket*>(data);
}

TcpServer* UnwrapServer(napi_env env, napi_value self) {
  void* data = nullptr;
  if (napi_unwrap(env, self, &data) != napi_ok || data == nullptr) {
    napi_throw_type_error(env, nullptr, "Geçersiz TCP sunucusu");
    return nullptr;
  }
  return static_cast<TcpServer*>(data);
}

napi_value BuildSocket(napi_env env, TcpSocket* sock, napi_value dispatch) {
  napi_value object = nullptr;
  napi_create_object(env, &object);

  /* Yöntemler aşağıda ayrı ayrı tanımlanır. */
  napi_value fn = nullptr;
  napi_create_function(env, "start", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 0;
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, nullptr, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    StartThreads(s);
    napi_value undefined = nullptr;
    napi_get_undefined(e, &undefined);
    return undefined;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "start", fn);

  napi_create_function(env, "send", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 1;
    napi_value args[1];
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, args, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    if (argc < 1) {
      napi_throw_type_error(e, nullptr, "send() için veri gerekli");
      return nullptr;
    }
    std::string bytes;
    if (!GetBytes(e, args[0], bytes)) {
      napi_throw_type_error(e, nullptr, "send() yalnızca string veya Buffer kabul eder");
      return nullptr;
    }
    if (s->closing.load() || s->fd.load() == INVALID_SOCKET) {
      napi_throw_error(e, nullptr, "TCP soketi kapalı");
      return nullptr;
    }
    size_t queued = bytes.size();
    {
      std::lock_guard<std::mutex> lock(s->mutex);
      s->queue.push_back(std::move(bytes));
    }
    s->cv.notify_all();
    napi_value result = nullptr;
    napi_create_double(e, static_cast<double>(queued), &result);
    return result;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "send", fn);

  napi_create_function(env, "close", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 0;
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, nullptr, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    MarkClosing(s);
    /* Önce soketi kapat: okuyucu iş parçacığı `recv` içinde bekliyorsa
       ancak bu şekilde uyanır. Aksi hâlde `join` kilitlenebilir. */
    CloseFd(s);
    JoinSocket(s);
    ReleaseRef(s);
    napi_value undefined = nullptr;
    napi_get_undefined(e, &undefined);
    return undefined;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "close", fn);

  napi_create_function(env, "pause", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 0;
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, nullptr, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    s->paused.store(true);
    napi_value undefined = nullptr;
    napi_get_undefined(e, &undefined);
    return undefined;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "pause", fn);

  napi_create_function(env, "resume", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 0;
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, nullptr, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    s->paused.store(false);
    s->cv.notify_all();
    napi_value undefined = nullptr;
    napi_get_undefined(e, &undefined);
    return undefined;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "resume", fn);

  napi_create_function(env, "setNoDelay", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 1;
    napi_value args[1];
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, args, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    bool enabled = true;
    if (argc > 0) napi_get_value_bool(e, args[0], &enabled);
    SOCKET fd = s->fd.load();
    if (fd != INVALID_SOCKET) {
      int value = enabled ? 1 : 0;
      setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&value), sizeof(value));
    }
    napi_value undefined = nullptr;
    napi_get_undefined(e, &undefined);
    return undefined;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "setNoDelay", fn);

  napi_create_function(env, "address", NAPI_AUTO_LENGTH, [](napi_env e, napi_callback_info i) -> napi_value {
    size_t argc = 0;
    napi_value self = nullptr;
    napi_get_cb_info(e, i, &argc, nullptr, &self, nullptr);
    TcpSocket* s = UnwrapSocket(e, self);
    if (s == nullptr) return nullptr;
    napi_value result = nullptr;
    napi_get_null(e, &result);
    SOCKET fd = s->fd.load();
    if (fd == INVALID_SOCKET) return result;
    sockaddr_storage storage{};
    int length = sizeof(storage);
    if (getpeername(fd, reinterpret_cast<sockaddr*>(&storage), &length) != 0) return result;
    char host[NI_MAXHOST] = {0};
    char service[NI_MAXSERV] = {0};
    if (getnameinfo(reinterpret_cast<sockaddr*>(&storage), length, host, sizeof(host), service,
                    sizeof(service), NI_NUMERICHOST | NI_NUMERICSERV) != 0) {
      return result;
    }
    napi_create_object(e, &result);
    napi_value value = nullptr;
    napi_create_string_utf8(e, host, NAPI_AUTO_LENGTH, &value);
    napi_set_named_property(e, result, "address", value);
    napi_create_int32(e, std::atoi(service), &value);
    napi_set_named_property(e, result, "port", value);
    return result;
  }, nullptr, &fn);
  napi_set_named_property(env, object, "address", fn);

  napi_wrap(env, object, sock, [](napi_env finalize_env, void* data, void* /*hint*/) {
    TcpSocket* s = static_cast<TcpSocket*>(data);
    if (s == nullptr) return;
    MarkClosing(s);
    CloseFd(s);
    JoinSocket(s);
    if (s->tsfn != nullptr) {
      napi_release_threadsafe_function(s->tsfn, napi_tsfn_release);
      s->tsfn = nullptr;
    }
    ReleaseRef(s);
    delete s;
  }, nullptr, nullptr);

  sock->env = env;
  if (napi_create_reference(env, object, 1, &sock->self_ref) != napi_ok) {
    sock->self_ref = nullptr;
  }
  napi_value name = nullptr;
  napi_create_string_utf8(env, "nexora-tcp-socket", NAPI_AUTO_LENGTH, &name);
  napi_create_threadsafe_function(env, dispatch, nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                  CallJs, &sock->tsfn);
  if (sock->tsfn != nullptr) napi_unref_threadsafe_function(env, sock->tsfn);
  return object;
}

void ConnectThread(TcpSocket* sock, std::string host, int port, int timeout_ms) {
  addrinfo hints{};
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  hints.ai_protocol = IPPROTO_TCP;
  addrinfo* list = nullptr;
  std::string service = std::to_string(port);
  int resolved = getaddrinfo(host.c_str(), service.c_str(), &hints, &list);
  if (resolved != 0) {
    if (!sock->closing.load()) {
      EmitError(sock, "getaddrinfo hatası: " + std::to_string(resolved));
    }
    return;
  }

  for (addrinfo* entry = list; entry != nullptr && !sock->closing.load(); entry = entry->ai_next) {
    SOCKET fd = socket(entry->ai_family, entry->ai_socktype, entry->ai_protocol);
    if (fd == INVALID_SOCKET) continue;

    u_long nonblocking = 1;
    ioctlsocket(fd, FIONBIO, &nonblocking);
    int connected = connect(fd, entry->ai_addr, static_cast<int>(entry->ai_addrlen));
    bool ok = connected == 0;
    if (!ok && WSAGetLastError() == WSAEWOULDBLOCK) {
      fd_set writable;
      FD_ZERO(&writable);
      FD_SET(fd, &writable);
      timeval timeout{timeout_ms / 1000, (timeout_ms % 1000) * 1000};
      int selected = select(0, nullptr, &writable, nullptr, &timeout);
      if (selected > 0) {
        int socket_error = 0;
        int length = sizeof(socket_error);
        getsockopt(fd, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&socket_error), &length);
        ok = socket_error == 0;
      }
    }

    if (!ok) {
      closesocket(fd);
      continue;
    }

    u_long blocking = 0;
    ioctlsocket(fd, FIONBIO, &blocking);
    int nodelay = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));
    sock->fd.store(fd);
    freeaddrinfo(list);
    if (sock->closing.load()) {
      CloseFd(sock);
      return;
    }
    EmitEvent(sock, "connect");
    return;
  }

  freeaddrinfo(list);
  if (!sock->closing.load()) EmitError(sock, "TCP bağlantısı kurulamadı: " + host + ":" + service);
}

napi_value CreateSocket(napi_env env, napi_callback_info info, bool from_handle) {
  size_t argc = 4;
  napi_value args[4];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  if (argc < 1) {
    napi_throw_type_error(env, nullptr, "Eksik argüman");
    return nullptr;
  }

  napi_value dispatch = args[argc - 1];
  napi_valuetype dispatch_type = napi_undefined;
  napi_typeof(env, dispatch, &dispatch_type);
  if (dispatch_type != napi_function) {
    napi_throw_type_error(env, nullptr, "dispatch bir fonksiyon olmalı");
    return nullptr;
  }

  TcpSocket* sock = new TcpSocket();
  napi_value object = BuildSocket(env, sock, dispatch);

  if (from_handle) {
    double handle = 0;
    if (napi_get_value_double(env, args[0], &handle) != napi_ok || handle <= 0) {
      napi_throw_type_error(env, nullptr, "Geçersiz soket tanıtıcısı");
      return nullptr;
    }
    sock->fd.store(static_cast<SOCKET>(handle));
    StartThreads(sock);
    return object;
  }

  char host_buffer[512] = {0};
  size_t host_length = 0;
  if (argc < 2 || napi_get_value_string_utf8(env, args[0], host_buffer, sizeof(host_buffer), &host_length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Geçersiz sunucu adresi");
    return nullptr;
  }
  int32_t port = 0;
  if (argc < 3 || napi_get_value_int32(env, args[1], &port) != napi_ok || port <= 0 || port > 65535) {
    napi_throw_type_error(env, nullptr, "Geçersiz port");
    return nullptr;
  }
  int32_t timeout = DEFAULT_CONNECT_TIMEOUT;
  if (argc >= 3) napi_get_value_int32(env, args[2], &timeout);
  if (timeout <= 0) timeout = DEFAULT_CONNECT_TIMEOUT;

  sock->connector = std::thread(ConnectThread, sock, std::string(host_buffer, host_length), port, timeout);
  return object;
}

napi_value Connect(napi_env env, napi_callback_info info) {
  return CreateSocket(env, info, false);
}

napi_value Adopt(napi_env env, napi_callback_info info) {
  return CreateSocket(env, info, true);
}

void AcceptLoop(TcpServer* server) {
  for (;;) {
    SOCKET listener = server->fd.load();
    if (listener == INVALID_SOCKET || server->closing.load()) break;
    sockaddr_storage storage{};
    int length = sizeof(storage);
    SOCKET client = accept(listener, reinterpret_cast<sockaddr*>(&storage), &length);
    if (client == INVALID_SOCKET) {
      if (server->closing.load()) break;
      continue;
    }
    int nodelay = 1;
    setsockopt(client, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));

    char host[NI_MAXHOST] = {0};
    char service[NI_MAXSERV] = {0};
    if (getnameinfo(reinterpret_cast<sockaddr*>(&storage), length, host, sizeof(host), service,
                    sizeof(service), NI_NUMERICHOST | NI_NUMERICSERV) != 0) {
      std::strncpy(host, "0.0.0.0", sizeof(host) - 1);
      std::strncpy(service, "0", sizeof(service) - 1);
    }

    EmitPayload* payload = new EmitPayload();
    payload->event = "connection";
    payload->handle = static_cast<unsigned long long>(client);
    payload->remoteAddress = host;
    payload->remotePort = std::atoi(service);
    EmitServer(server, payload);
  }
}

napi_value ServerListen(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_value self = nullptr;
  napi_get_cb_info(env, info, &argc, args, &self, nullptr);
  TcpServer* server = UnwrapServer(env, self);
  if (server == nullptr) return nullptr;
  if (server->fd.load() != INVALID_SOCKET) {
    napi_throw_error(env, nullptr, "Sunucu zaten dinliyor");
    return nullptr;
  }

  char host_buffer[512] = {0};
  size_t host_length = 0;
  if (argc < 1 || napi_get_value_string_utf8(env, args[0], host_buffer, sizeof(host_buffer), &host_length) != napi_ok) {
    std::strncpy(host_buffer, "127.0.0.1", sizeof(host_buffer) - 1);
    host_length = std::strlen(host_buffer);
  }
  int32_t port = 0;
  if (argc >= 2) napi_get_value_int32(env, args[1], &port);
  if (port < 0 || port > 65535) {
    napi_throw_type_error(env, nullptr, "Geçersiz port");
    return nullptr;
  }

  addrinfo hints{};
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  hints.ai_protocol = IPPROTO_TCP;
  hints.ai_flags = AI_PASSIVE;
  addrinfo* list = nullptr;
  std::string service = std::to_string(port);
  const char* host = host_length > 0 ? host_buffer : nullptr;
  int resolved = getaddrinfo(host, service.c_str(), &hints, &list);
  if (resolved != 0) {
    napi_throw_error(env, nullptr, "Sunucu adresi çözümlenemedi");
    return nullptr;
  }

  SOCKET listener = INVALID_SOCKET;
  for (addrinfo* entry = list; entry != nullptr; entry = entry->ai_next) {
    listener = socket(entry->ai_family, entry->ai_socktype, entry->ai_protocol);
    if (listener == INVALID_SOCKET) continue;
    int reuse = 1;
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&reuse), sizeof(reuse));
    if (bind(listener, entry->ai_addr, static_cast<int>(entry->ai_addrlen)) == 0 &&
        listen(listener, SOMAXCONN) == 0) {
      break;
    }
    closesocket(listener);
    listener = INVALID_SOCKET;
  }
  freeaddrinfo(list);
  if (listener == INVALID_SOCKET) {
    napi_throw_error(env, nullptr, "Sunucu başlatılamadı (port kullanımda olabilir)");
    return nullptr;
  }

  server->fd.store(listener);
  server->closing.store(false);
  server->acceptor = std::thread(AcceptLoop, server);

  sockaddr_storage storage{};
  int length = sizeof(storage);
  int bound_port = port;
  if (getsockname(listener, reinterpret_cast<sockaddr*>(&storage), &length) == 0) {
    if (storage.ss_family == AF_INET) {
      bound_port = ntohs(reinterpret_cast<sockaddr_in*>(&storage)->sin_port);
    } else if (storage.ss_family == AF_INET6) {
      bound_port = ntohs(reinterpret_cast<sockaddr_in6*>(&storage)->sin6_port);
    }
  }

  napi_value result = nullptr;
  napi_create_object(env, &result);
  napi_value value = nullptr;
  napi_create_string_utf8(env, host_buffer, NAPI_AUTO_LENGTH, &value);
  napi_set_named_property(env, result, "address", value);
  napi_create_int32(env, bound_port, &value);
  napi_set_named_property(env, result, "port", value);
  return result;
}

napi_value ServerClose(napi_env env, napi_callback_info info) {
  size_t argc = 0;
  napi_value self = nullptr;
  napi_get_cb_info(env, info, &argc, nullptr, &self, nullptr);
  TcpServer* server = UnwrapServer(env, self);
  if (server == nullptr) return nullptr;
  if (!server->closing.exchange(true)) {
    SOCKET fd = server->fd.exchange(INVALID_SOCKET);
    if (fd != INVALID_SOCKET) {
      shutdown(fd, SD_BOTH);
      closesocket(fd);
    }
  }
  JoinThread(server->acceptor);
  napi_value undefined = nullptr;
  napi_get_undefined(env, &undefined);
  return undefined;
}

napi_value ServerAddress(napi_env env, napi_callback_info info) {
  size_t argc = 0;
  napi_value self = nullptr;
  napi_get_cb_info(env, info, &argc, nullptr, &self, nullptr);
  TcpServer* server = UnwrapServer(env, self);
  if (server == nullptr) return nullptr;
  napi_value result = nullptr;
  napi_get_null(env, &result);
  SOCKET fd = server->fd.load();
  if (fd == INVALID_SOCKET) return result;
  sockaddr_storage storage{};
  int length = sizeof(storage);
  if (getsockname(fd, reinterpret_cast<sockaddr*>(&storage), &length) != 0) return result;
  char host[NI_MAXHOST] = {0};
  char service[NI_MAXSERV] = {0};
  if (getnameinfo(reinterpret_cast<sockaddr*>(&storage), length, host, sizeof(host), service,
                  sizeof(service), NI_NUMERICHOST | NI_NUMERICSERV) != 0) {
    return result;
  }
  napi_create_object(env, &result);
  napi_value value = nullptr;
  napi_create_string_utf8(env, host, NAPI_AUTO_LENGTH, &value);
  napi_set_named_property(env, result, "address", value);
  napi_create_int32(env, std::atoi(service), &value);
  napi_set_named_property(env, result, "port", value);
  return result;
}

napi_value CreateServer(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1) {
    napi_throw_type_error(env, nullptr, "dispatch bir fonksiyon olmalı");
    return nullptr;
  }
  napi_valuetype type = napi_undefined;
  napi_typeof(env, args[0], &type);
  if (type != napi_function) {
    napi_throw_type_error(env, nullptr, "dispatch bir fonksiyon olmalı");
    return nullptr;
  }

  TcpServer* server = new TcpServer();
  napi_value object = nullptr;
  napi_create_object(env, &object);

  napi_value fn = nullptr;
  napi_create_function(env, "listen", NAPI_AUTO_LENGTH, ServerListen, nullptr, &fn);
  napi_set_named_property(env, object, "listen", fn);
  napi_create_function(env, "close", NAPI_AUTO_LENGTH, ServerClose, nullptr, &fn);
  napi_set_named_property(env, object, "close", fn);
  napi_create_function(env, "address", NAPI_AUTO_LENGTH, ServerAddress, nullptr, &fn);
  napi_set_named_property(env, object, "address", fn);

  napi_wrap(env, object, server, [](napi_env finalize_env, void* data, void* /*hint*/) {
    TcpServer* s = static_cast<TcpServer*>(data);
    if (s == nullptr) return;
    s->closing.store(true);
    SOCKET fd = s->fd.exchange(INVALID_SOCKET);
    if (fd != INVALID_SOCKET) {
      shutdown(fd, SD_BOTH);
      closesocket(fd);
    }
    JoinThread(s->acceptor);
    if (s->tsfn != nullptr) {
      napi_release_threadsafe_function(s->tsfn, napi_tsfn_release);
      s->tsfn = nullptr;
    }
    if (s->self_ref != nullptr && s->env != nullptr) {
      napi_delete_reference(s->env, s->self_ref);
      s->self_ref = nullptr;
    }
    delete s;
  }, nullptr, nullptr);

  server->env = env;
  napi_create_reference(env, object, 1, &server->self_ref);
  napi_value name = nullptr;
  napi_create_string_utf8(env, "nexora-tcp-server", NAPI_AUTO_LENGTH, &name);
  napi_create_threadsafe_function(env, args[0], nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                  CallJs, &server->tsfn);
  if (server->tsfn != nullptr) napi_unref_threadsafe_function(env, server->tsfn);
  return object;
}

napi_value Info(napi_env env, napi_callback_info /*info*/) {
  napi_value result = nullptr;
  napi_create_object(env, &result);
  napi_value value = nullptr;
  napi_create_string_utf8(env, "cpp", NAPI_AUTO_LENGTH, &value);
  napi_set_named_property(env, result, "backend", value);
  napi_create_int32(env, NAPI_VERSION, &value);
  napi_set_named_property(env, result, "napiVersion", value);
  napi_create_string_utf8(env, "winsock", NAPI_AUTO_LENGTH, &value);
  napi_set_named_property(env, result, "transport", value);
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  WSADATA data{};
  WSAStartup(MAKEWORD(2, 2), &data);

  napi_value fn = nullptr;
  napi_create_function(env, "connect", NAPI_AUTO_LENGTH, Connect, nullptr, &fn);
  napi_set_named_property(env, exports, "connect", fn);
  napi_create_function(env, "adopt", NAPI_AUTO_LENGTH, Adopt, nullptr, &fn);
  napi_set_named_property(env, exports, "adopt", fn);
  napi_create_function(env, "createServer", NAPI_AUTO_LENGTH, CreateServer, nullptr, &fn);
  napi_set_named_property(env, exports, "createServer", fn);
  napi_create_function(env, "info", NAPI_AUTO_LENGTH, Info, nullptr, &fn);
  napi_set_named_property(env, exports, "info", fn);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
