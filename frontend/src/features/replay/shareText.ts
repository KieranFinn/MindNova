/** 即使作为文本也不带源码、凭据、私有定位信息或嵌入式传输数据。 */
export function publicText(raw: unknown, max = 12000) {
  if (typeof raw !== 'string') return '';
  const text = raw.slice(0, 96000)
    .replace(/^[ \t]*(?:\x60{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:^[ \t]*(?:\x60{3,}|~{3,})[ \t]*$|(?![\s\S])))?/gm, '〔代码已移除〕')
    .replace(/<!(?:doctype|--)[\s\S]*|<(?:html|head|body|iframe|script|style|svg)\b[\s\S]*/gi, '〔网页内容已移除〕')
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, '〔私钥已移除〕')
    .replace(/(?:https?|file|dmq|data|javascript|blob):[^\s，。）；〉<>"']+|(?:\/Users\/|\/home\/|\/var\/folders\/)[^\s]+/gi, '〔链接已移除〕')
    .replace(/[\w.+-]{1,128}@[\w.-]{1,192}\.[a-z]{2,}/gi, '〔邮箱已移除〕')
    .replace(/(?:api[_ -]?key|authorization|x-api-key|cookie|x-auth-token|(?:access|refresh|auth)[_ -]?token|session[_-]?id|client[_-]?secret|password|secret|token|密钥|口令|密码)["' \t]*[=:：][^\n]*/gi, '〔凭据已移除〕')
    .replace(/\b(?:bearer\s+\S+|(?:sk|ds)[-_][A-Za-z0-9_-]{6,}|(?:gh[pousr]_|github_pat_|xox[baprs]-)[\w-]+|AKIA[A-Z0-9]{16}|AIza[\w-]{25,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/gi, '〔凭据已移除〕')
    .replace(/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}|[A-Za-z\d_+-]{30,}(?:[./=][A-Za-z\d_+/-]+)*/gi, '〔标识已移除〕')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') + (text.length > max || raw.length > 96000 ? '\n〔原文较长，仅保留节选〕' : '');
}
