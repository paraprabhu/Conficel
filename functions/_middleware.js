export async function onRequest(context) {
  const url = new URL(context.request.url);

  // Route only the root URL by Cloudflare's country code. Direct regional URLs
  // (/in/, /us/, /eu/, /ae/) are never redirected, so region switching remains stable.
  if (url.pathname === "/" || url.pathname === "/index.html") {
    const country = (context.request.cf && context.request.cf.country) || "IN";
    const euCountries = new Set([
      "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
      "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
      "PL", "PT", "RO", "SK", "SI", "ES", "SE",
      "GB", "CH", "NO", "IS", "LI"
    ]);

    // USA is the default for visitors from unsupported or unknown countries.
    let region = "/us/";
    if (country === "IN") region = "/in/";
    else if (country === "US") region = "/us/";
    else if (country === "AE") region = "/ae/";
    else if (euCountries.has(country)) region = "/eu/";

    const destination = new URL(region, url);
    destination.search = url.search;
    return new Response(null, {
      status: 302,
      headers: {
        "Location": destination.toString(),
        "Cache-Control": "private, no-store, max-age=0"
      }
    });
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
