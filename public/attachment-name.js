const previewTypes = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'], ['webp', 'image/webp'],
  ['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['mp4', 'video/mp4'],
]);

export function attachmentPreviewType(name) {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1];
  return previewTypes.get(extension?.toLowerCase());
}

export function normalizeAttachmentName(value) {
  const name = value.replace(/[\p{Cc}\p{Cf}/\\]/gu, '_').trim();
  if (!name || name === '.' || name === '..' || new TextEncoder().encode(name).length > 255) return null;
  return name;
}
