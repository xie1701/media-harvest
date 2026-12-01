// 标题 → 目录名：去话题标签、emoji、标点，保留中英文数字，长了截断
export function slug(title, fallback = 'untitled', max = 40) {
  let s = String(title || '')
    .replace(/#[^\s#]+/g, ' ')            // 去 #话题
    .replace(/\[[^\]]*\]/g, ' ')          // 去 [话题] 残留
    .replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{2BFF}\u{FE0F}\u{200D}\u{3030}\u{303D}]/gu, ' ') // emoji
    .replace(/[\\/:*?"<>|｜、，。！？；：（）()【】「」《》~～·…—\-]+/g, '-')
    .replace(/\s+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!s) s = String(fallback);
  return s.slice(0, max);
}
