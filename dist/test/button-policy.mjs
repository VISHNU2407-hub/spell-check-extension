// src/content/button-policy.ts
function shouldShowButton(v) {
  if (!v.extensionEnabled) return false;
  if (!v.showAiButton) return false;
  if (v.siteExcluded) return false;
  if (!v.fieldEligible) return false;
  if (!v.hasText && !v.isBusy) return false;
  return true;
}
export {
  shouldShowButton
};
