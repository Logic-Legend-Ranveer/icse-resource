const TITLE_LIMIT = 69; // Strictly under 70 characters (66 chars + "...")
const DESCRIPTION_LIMIT = 159; // Strictly under 160 characters (156 chars + "...")

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncateWithEllipsis(str, maxLength) {
  const text = String(str);
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3).trimEnd()}...`;
}

function findFileById(nodes, targetId, parentPath = []) {
  if (!Array.isArray(nodes)) return null;
  for (const node of nodes) {
    const currentPath = [...parentPath, node.name];
    if (node.type === "file" && (node.fileId === targetId || node.id === targetId)) {
      return {
        name: node.name,
        path: currentPath,
      };
    }
    if (node.type === "folder" && node.children) {
      const found = findFileById(node.children, targetId, currentPath);
      if (found) return found;
    }
  }
  return null;
}

export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);

  // Redirect old/alternate *.pages.dev subdomains to the primary domain
  const LEGACY_HOSTS = ["icse-resources1.pages.dev", "icseresources.pages.dev"];
  if (LEGACY_HOSTS.includes(url.hostname)) {
    const targetUrl = `https://icse-resource.pages.dev${url.pathname}${url.search}`;
    return Response.redirect(targetUrl, 301);
  }

  // Only intercept root requests containing ?file=
  if (url.pathname !== "/" || !url.searchParams.has("file")) {
    return next();
  }

  const fileId = (url.searchParams.get("file") || "").trim();
  const response = await next();

  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || !contentType.includes("text/html") || !fileId) {
    return response;
  }

  let matchedFile = null;
  try {
    const filesRes = await fetch(`${url.origin}/files.json`, {
      cf: { cacheTtl: 3600, cacheEverything: true },
    });
    if (filesRes.ok) {
      const filesTree = await filesRes.json();
      matchedFile = findFileById(filesTree, fileId);
    }
  } catch {
    // Fall back to default HTML if files.json lookup fails
  }

  // Prevent soft-404 indexing if an unknown ?file= ID is requested
  if (!matchedFile) {
    return new HTMLRewriter()
      .on('meta[name="robots"]', {
        element(el) {
          el.setAttribute("content", "noindex, follow");
        },
      })
      .transform(response);
  }

  const canonicalUrl = `https://icse-resource.pages.dev/?file=${encodeURIComponent(fileId)}`;
  // Remove the filename at the end (.slice(0, -1)) and keep only the first 2 folders (.slice(0, 2))
  const shortBreadcrumb = matchedFile.path.slice(0, -1).slice(0, 2).join(" > ");

  const rawTitle = `${matchedFile.name}`;
  const rawDescription = shortBreadcrumb
    ? `ICSE Class 10 study resource: ${matchedFile.name} (${shortBreadcrumb}).`
    : `ICSE Class 10 study resource: ${matchedFile.name}.`;

  const pageTitle = truncateWithEllipsis(rawTitle, TITLE_LIMIT);
  const pageDescription = truncateWithEllipsis(rawDescription, DESCRIPTION_LIMIT);

  return new HTMLRewriter()
    .on("title", {
      element(el) {
        el.setInnerContent(pageTitle);
      },
    })
    .on('link[rel="canonical"]', {
      element(el) {
        el.setAttribute("href", canonicalUrl);
      },
    })
    .on('meta[name="title"]', {
      element(el) {
        el.setAttribute("content", pageTitle);
      },
    })
    .on('meta[name="description"]', {
      element(el) {
        el.setAttribute("content", pageDescription);
      },
    })
    .on('meta[property="og:url"]', {
      element(el) {
        el.setAttribute("content", canonicalUrl);
      },
    })
    .on('meta[property="og:title"]', {
      element(el) {
        el.setAttribute("content", pageTitle);
      },
    })
    .on('meta[property="og:description"]', {
      element(el) {
        el.setAttribute("content", pageDescription);
      },
    })
    .on('meta[property="twitter:url"]', {
      element(el) {
        el.setAttribute("content", canonicalUrl);
      },
    })
    .on('meta[property="twitter:title"]', {
      element(el) {
        el.setAttribute("content", pageTitle);
      },
    })
    .on('meta[property="twitter:description"]', {
      element(el) {
        el.setAttribute("content", pageDescription);
      },
    })
    .on("div#root", {
      element(el) {
        el.setInnerContent(
          `<main class="sr-only">
            <nav aria-label="Breadcrumb">${escapeHtml(shortBreadcrumb)}</nav>
            <h1>${escapeHtml(matchedFile.name)}</h1>
            <p>${escapeHtml(pageDescription)}</p>
          </main>`,
          { html: true }
        );
      },
    })
    .transform(response);
}