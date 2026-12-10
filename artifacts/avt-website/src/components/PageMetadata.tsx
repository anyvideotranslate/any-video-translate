import { useEffect } from "react";
import { useLocation } from "wouter";
import { pageSeo } from "@/lib/seo";

export default function PageMetadata() {
  const [path] = useLocation();
  useEffect(() => {
    const seo = pageSeo(path);
    document.title = seo.title;
    const meta = (key: string, value: string, property = false) => {
      const attr = property ? "property" : "name";
      let element = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
      if (!element) { element = document.createElement("meta"); element.setAttribute(attr, key); document.head.append(element); }
      element.content = value;
    };
    meta("description", seo.description); meta("robots", seo.robots);
    meta("og:title", seo.title, true); meta("og:description", seo.description, true);
    meta("og:url", seo.url, true); meta("og:image", seo.image, true);
    meta("og:type", "website", true); meta("og:image:width", "1200", true); meta("og:image:height", "630", true);
    meta("og:image:alt", "Any Video Translate — A voice that sounds real and authentic.", true);
    meta("twitter:card", "summary_large_image"); meta("twitter:title", seo.title);
    meta("twitter:description", seo.description); meta("twitter:image", seo.image);
    meta("twitter:image:alt", "Any Video Translate — A voice that sounds real and authentic.");
    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) { canonical = document.createElement("link"); canonical.rel = "canonical"; document.head.append(canonical); }
    canonical.href = seo.url;
  }, [path]);
  return null;
}
