import { pageSeo } from "./seo";
const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => entities[c]);
export function htmlDocument(template: string, pathname: string, body = "") {
  const s = pageSeo(pathname);
  const head = [
    `<title>${escapeHtml(s.title)}</title>`,
    `<meta name="description" content="${escapeHtml(s.description)}">`,
    `<meta name="robots" content="${s.robots}">`,
    `<link rel="canonical" href="${escapeHtml(s.url)}">`,
    ...Object.entries({ title: s.title, description: s.description, type: "website", url: s.url,
      image: s.image, "image:width": "1200", "image:height": "630",
      "image:alt": "Any Video Translate — A voice that sounds real and authentic." })
      .map(([key, value]) => `<meta property="og:${key}" content="${escapeHtml(value)}">`),
    ...Object.entries({ card: "summary_large_image", title: s.title, description: s.description,
      image: s.image, "image:alt": "Any Video Translate — A voice that sounds real and authentic." })
      .map(([key, value]) => `<meta name="twitter:${key}" content="${escapeHtml(value)}">`),
  ].join("\n    ");
  return template.replace(/<title>[\s\S]*?<\/title>/gi, "")
    .replace(/<meta\b[^>]*(?:name=["'](?:description|robots|twitter:[^"']+)["']|property=["']og:[^"']+["'])[^>]*>/gi, "")
    .replace(/<link\b[^>]*rel=["']canonical["'][^>]*>/gi, "")
    .replace("</head>", `    ${head}\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root">${body}</div>`);
}
