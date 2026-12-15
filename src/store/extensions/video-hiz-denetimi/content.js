(() => {
  const KEY = 'nexora-video-hiz-denetimi'
  if (document.getElementById(KEY)) return
  const toast = document.createElement('div')
  toast.id = KEY
  Object.assign(toast.style, {
    position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)',
    padding: '7px 14px', borderRadius: '999px', background: 'rgba(15,15,22,0.92)',
    color: '#fff', font: '13px/1.4 system-ui, sans-serif', display: 'none',
    pointerEvents: 'none', boxShadow: '0 6px 20px rgba(0,0,0,0.32)', zIndex: '2147483647'
  })
  toast.setAttribute('aria-live', 'polite')
  document.documentElement.appendChild(toast)
  let timer = null
  const show = (text) => {
    toast.textContent = text
    toast.style.display = 'block'
    clearTimeout(timer)
    timer = setTimeout(() => { toast.style.display = 'none' }, 1400)
  }
  const pickVideo = () => {
    const videos = [...document.querySelectorAll('video')]
    if (!videos.length) return null
    return videos.find((video) => !video.paused) || videos[0]
  }
  window.addEventListener('keydown', (event) => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const target = event.target
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
    const video = pickVideo()
    if (!video) return
    event.preventDefault()
    const delta = event.key === 'ArrowRight' ? 0.25 : -0.25
    const next = Math.min(4, Math.max(0.25, Math.round(((video.playbackRate || 1) + delta) * 100) / 100))
    video.playbackRate = next
    show('Oynatma hızı: ' + next + '×')
  }, true)
})()
