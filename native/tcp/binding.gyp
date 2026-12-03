{
  "targets": [
    {
      "target_name": "nexora_tcp",
      "sources": ["tcp_addon.cc"],
      "cflags_cc": ["-std=c++17"],
      "conditions": [
        ["OS=='win'", {
          "libraries": ["-lws2_32"],
          "defines": ["_WIN32_WINNT=0x0601"]
        }]
      ]
    }
  ]
}
