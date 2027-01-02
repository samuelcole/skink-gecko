import { useSyncExternalStore } from "react";

// Gecko sets this attribute when a page takes over the chrome window. The
// CSS hides both composer surfaces and Settings, independently of the edge.
const fullscreenAttr = "inDOMFullscreen";
export const pageFullscreen = () => document.documentElement.hasAttribute(fullscreenAttr);
function followFullscreen(changed: () => void) {
  const observer = new window.MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true, attributeFilter: [fullscreenAttr, fullscreenAttr.toLowerCase()],
  });
  return () => observer.disconnect();
}
export function usePageFullscreen() {
  return useSyncExternalStore(followFullscreen, pageFullscreen);
}
