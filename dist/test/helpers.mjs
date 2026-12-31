// src/utils/helpers.ts
function isExcludedSite(hostname, excludedSites) {
  const host = hostname.toLowerCase();
  return excludedSites.some((entry) => {
    const e = entry.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
    if (!e) return false;
    return host === e || host.endsWith("." + e);
  });
}
function tokenizeWithSeparators(text) {
  return text.match(/[A-Za-z']+|[^A-Za-z']+/g) ?? [];
}
function countChangedWords(before, after) {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  const n = Math.max(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) changed++;
  }
  return changed;
}
function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}
function debounce(fn, ms) {
  let t;
  return (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
var PROTECTED_RE = /^(https?:\/\/|www\.|ftp:\/\/|mailto:)|@|#|[\w.+-]+@[\w-]+\.[\w.]+|\.\w{2,}$|:\/\//;
function looksProtected(word) {
  if (!word) return true;
  if (/\d/.test(word) && /[A-Za-z]/.test(word) && word.length <= 12 && /^\w+$/.test(word)) {
    if (/[A-Z]/.test(word) && /\d/.test(word)) return true;
  }
  if (PROTECTED_RE.test(word)) return true;
  if (/^['-]|['-]$/.test(word)) return true;
  if (word.includes("/") || word.includes("\\") || word.includes(":")) return true;
  return false;
}
function preserveCase(original, corrected) {
  if (!original || !corrected) return corrected;
  if (original === original.toUpperCase() && original.length > 1) return corrected.toUpperCase();
  if (original[0] === original[0]?.toUpperCase()) {
    return corrected.charAt(0).toUpperCase() + corrected.slice(1);
  }
  return corrected;
}
export {
  clamp,
  countChangedWords,
  debounce,
  isExcludedSite,
  looksProtected,
  preserveCase,
  tokenizeWithSeparators
};
