export async function onRequest(context) {
  const url = new URL(context.request.url);

  // India is ConfiCel's default market. Keep regional pages directly accessible
  // while sending root-domain visitors and crawlers to the India experience.
  if (url.pathname === "/" || url.pathname === "/index.html") {
    const destination = new URL("/in/", url);
    destination.search = url.search;
    return Response.redirect(destination.toString(), 302);
  }

  if (url.pathname === "/robots.txt") {
    const body = [
      "User-agent: *",
      "Allow: /",
      "",
      "Sitemap: https://conficel.com/sitemap.xml",
      ""
    ].join("\n");

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=300"
      }
    });
  }

  if (url.pathname === "/sitemap.xml") {
    const body = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\"\n        xmlns:xhtml=\"http://www.w3.org/1999/xhtml\">\n  <url>\n    <loc>https://conficel.com/in/</loc>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-IN\" href=\"https://conficel.com/in/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-US\" href=\"https://conficel.com/us/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-150\" href=\"https://conficel.com/eu/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-AE\" href=\"https://conficel.com/ae/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"x-default\" href=\"https://conficel.com/in/\"/>\n  </url>\n  <url>\n    <loc>https://conficel.com/us/</loc>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-IN\" href=\"https://conficel.com/in/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-US\" href=\"https://conficel.com/us/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-150\" href=\"https://conficel.com/eu/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-AE\" href=\"https://conficel.com/ae/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"x-default\" href=\"https://conficel.com/in/\"/>\n  </url>\n  <url>\n    <loc>https://conficel.com/eu/</loc>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-IN\" href=\"https://conficel.com/in/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-US\" href=\"https://conficel.com/us/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-150\" href=\"https://conficel.com/eu/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-AE\" href=\"https://conficel.com/ae/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"x-default\" href=\"https://conficel.com/in/\"/>\n  </url>\n  <url>\n    <loc>https://conficel.com/ae/</loc>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-IN\" href=\"https://conficel.com/in/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-US\" href=\"https://conficel.com/us/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-150\" href=\"https://conficel.com/eu/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"en-AE\" href=\"https://conficel.com/ae/\"/>\n    <xhtml:link rel=\"alternate\" hreflang=\"x-default\" href=\"https://conficel.com/in/\"/>\n  </url>\n</urlset>\n";

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=300"
      }
    });
  }

  return context.next();
}
