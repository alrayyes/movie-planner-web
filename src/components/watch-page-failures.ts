import { createFailureHandler } from "../lib/errors/failures";
import { ERROR_TOAST, ERROR_TOAST_DISMISS } from "../lib/ui/classes";

// Plain DOM, not ErrorToast.svelte: this has to work when a chunk won't load.
function showToast(message: string) {
  const toast = document.createElement("div");
  toast.setAttribute("role", "alert");
  toast.className = `${ERROR_TOAST} fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md`;
  const text = document.createElement("p");
  text.className = "min-w-0 flex-1 break-words";
  text.textContent = message;
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = ERROR_TOAST_DISMISS;
  dismiss.setAttribute("aria-label", "Dismiss error");
  dismiss.textContent = "✕";
  dismiss.addEventListener("click", () => toast.remove());
  toast.append(text, dismiss);
  // One at a time: a second toast would sit on top of the first.
  document.querySelector("[data-failure-toast]")?.remove();
  toast.dataset.failureToast = "";
  // Behind a modal dialog it would be inert.
  (document.querySelector("dialog:modal") ?? document.body).append(toast);
}

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    // Reading the property itself throws where storage is disabled.
    return null;
  }
}

export function watchPageFailures() {
  // A soft navigation onto a newer deploy runs that deploy's script as well.
  const page = window as Window & { watchingFailures?: boolean };
  if (page.watchingFailures) return;
  page.watchingFailures = true;
  const failures = createFailureHandler({
    storage: sessionStore(),
    reload: () => window.location.reload(),
    show: showToast,
  });
  // https://vite.dev/guide/build#load-error-handling
  // Not prevented: that would resolve the import with undefined.
  window.addEventListener("vite:preloadError", () => failures.chunkFailed());
  // Astro imports an island's component itself and only raises this.
  document.addEventListener("astro:hydration-error", () => failures.chunkFailed());
  window.addEventListener("unhandledrejection", (event) => failures.unexpected(event.reason));
  window.addEventListener("error", (event) => {
    // Without an error object it's browser noise, such as a ResizeObserver loop.
    if (event.error) failures.unexpected(event.error);
  });
}
