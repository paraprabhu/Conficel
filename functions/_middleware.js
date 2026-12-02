export async function onRequest(context) {
  const url = new URL(context.request.url);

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
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://conficel.com/</loc></url>
  <url><loc>https://conficel.com/in/</loc></url>
  <url><loc>https://conficel.com/us/</loc></url>
  <url><loc>https://conficel.com/eu/</loc></url>
  <url><loc>https://conficel.com/ae/</loc></url>
</urlset>
`;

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
