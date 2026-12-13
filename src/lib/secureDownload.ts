const TURNSTILE_SITE_KEY = "0x4AAAAAAGtHS95FURzATp7E";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          "error-callback"?: () => void;
        }
      ) => string;
      remove: (widgetId: string) => void;
    };
  }
}

function getTurnstileToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!window.turnstile) {
      reject(new Error("Security check is still loading. Please try again in a second."));
      return;
    }

    const container = document.createElement("div");
    container.style.display = "none";
    document.body.appendChild(container);

    const widgetId = window.turnstile.render(container, {
      sitekey: TURNSTILE_SITE_KEY,
      callback: (token) => {
        window.turnstile?.remove(widgetId);
        container.remove();
        resolve(token);
      },
      "error-callback": () => {
        window.turnstile?.remove(widgetId);
        container.remove();
        reject(new Error("Browser verification failed."));
      },
    });
  });
}

export async function triggerSecureDownload(fileId: string, fileName?: string): Promise<void> {
  const turnstileToken = await getTurnstileToken();

  const res = await fetch("/api/download-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileId, turnstileToken }),
  });

  const data = await res.json();
  if (!res.ok || !data.url) {
    throw new Error(data.error || "Unable to start download.");
  }

  const downloadUrl = fileName
    ? `${data.url}&name=${encodeURIComponent(fileName)}`
    : data.url;

  const link = document.createElement("a");
  link.href = downloadUrl;
  if (fileName) link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}