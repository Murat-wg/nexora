'use strict'

const STOPWORDS = new Set([
  've', 'bir', 'bu', 'şu', 'o', 'ile', 'için', 'olan', 'olarak', 'birçok', 'çok', 'daha', 'en',
  'ne', 'nedir', 'nasıl', 'neden', 'hangi', 'hangisi', 'mı', 'mi', 'mu', 'mü', 'de', 'da', 'ki',
  'the', 'and', 'for', 'with', 'that', 'this', 'is', 'are', 'was', 'were', 'what', 'how', 'why',
  'of', 'to', 'in', 'on', 'a', 'an', 'it', 'as', 'by', 'from', 'or'
])

function sentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 24)
    .slice(0, 400)
}

function keywords(text) {
  const words = String(text || '')
    .toLocaleLowerCase('tr-TR')
    .match(/[\p{L}\p{N}]{3,}/gu) || []
  return words.filter((word) => !STOPWORDS.has(word))
}

function scoreSentence(sentence, weights) {
  const words = keywords(sentence)
  if (!words.length) return 0
  return words.reduce((sum, word) => sum + (weights.get(word) || 0), 0) / Math.sqrt(words.length)
}

function summarize(text, count = 5) {
  const list = sentences(text)
  if (!list.length) return 'Sayfada özetlenecek yeterli metin bulunamadı.'
  const weights = new Map()
  for (const word of keywords(text)) weights.set(word, (weights.get(word) || 0) + 1)
  return list
    .map((sentence, index) => ({ sentence, index, score: scoreSentence(sentence, weights) + (index < 3 ? 1.5 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .sort((a, b) => a.index - b.index)
    .map((item) => '• ' + item.sentence)
    .join('\n')
}

function headings(text, title) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const found = lines
    .filter((line) => line.length <= 90 && (/^#{1,6}\s/.test(line) || /^\d+[.)]\s/.test(line) || /^[A-ZÇĞİÖŞÜ][\wçğıöşüÇĞİÖŞÜ ,:-]{3,70}$/.test(line)))
    .map((line) => line.replace(/^#{1,6}\s*/, ''))
    .slice(0, 24)
  if (title) found.unshift(title)
  return found.length
    ? [...new Set(found)].map((line) => '• ' + line).join('\n')
    : 'Bu sayfada belirgin bir başlık bulunamadı.'
}

function answerQuestion(question, text) {
  const list = sentences(text)
  if (!list.length) {
    return 'Bu soru için sayfa bağlamı gerekiyor. Bir web sayfası açıp “Bu sayfaya sor” seçeneğini işaretleyin veya sayfayı özetleyin.'
  }
  const terms = new Set(keywords(question).slice(0, 12))
  if (!terms.size) return summarize(text, 4)
  const ranked = list
    .map((sentence, index) => {
      const found = keywords(sentence).filter((word) => terms.has(word)).length
      return { sentence, index, found }
    })
    .filter((item) => item.found > 0)
    .sort((a, b) => b.found - a.found)
    .slice(0, 4)
  if (!ranked.length) return 'Bu soruyla eşleşen bir bölüm bulamadım. Sayfadaki ana başlıklar:\n\n' + summarize(text, 3)
  return ranked
    .sort((a, b) => a.index - b.index)
    .map((item) => '• ' + item.sentence)
    .join('\n')
}

function answerLocal({ question = '', mode = 'chat', text = '', title = '' } = {}) {
  if (mode === 'summary') return summarize(text, 6)
  if (mode === 'headings') return headings(text, title)
  return answerQuestion(question, text) || 'Yanıt üretilemedi.'
}

module.exports = { answerLocal, summarize, headings }
