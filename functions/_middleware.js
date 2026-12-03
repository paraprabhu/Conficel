export async function onRequest(context) {
  const url = new URL(context.request.url);

  // Search crawlers should see the neutral root page and its canonical/hreflang
  // metadata. Human visitors are geo-routed to their regional experience.
  if (url.pathname === "/" || url.pathname === "/index.html") {
    const userAgent = context.request.headers.get("user-agent") || "";
    const isCrawler = /Googlebot|Google-InspectionTool|Bingbot|DuckDuckBot|Baiduspider|YandexBot|Applebot|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot/i.test(userAgent);

    if (isCrawler) {
      return context.next();
    }

    const country = (context.request.cf && context.request.cf.country) || "IN";
    const europeCountries = new Set([
      "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
      "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
      "PL", "PT", "RO", "SK", "SI", "ES", "SE",
      "CH", "NO", "IS", "LI"
    ]);

    let region = "/in/";
    if (country === "GB") {
      region = "/uk/";
    } else if (country === "US") {
      region = "/us/";
    } else if (country === "AE") {
      region = "/ae/";
    } else if (europeCountries.has(country)) {
      region = "/eu/";
    }

    const destination = new URL(region, url);
    destination.search = url.search;

    return new Response(null, {
      status: 302,
      headers: {
        Location: destination.toString(),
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
    const locations = [
      "https://conficel.com/",
      "https://conficel.com/in/",
      "https://conficel.com/us/",
      "https://conficel.com/uk/",
      "https://conficel.com/eu/",
      "https://conficel.com/ae/"
    ];
    const alternates = [
      ["en-IN", "https://conficel.com/in/"],
      ["en-US", "https://conficel.com/us/"],
      ["en-GB", "https://conficel.com/uk/"],
      ["en", "https://conficel.com/eu/"],
      ["en-AE", "https://conficel.com/ae/"],
      ["x-default", "https://conficel.com/"]
    ];

    const entries = locations.map((location) => {
      const links = alternates.map(([language, href]) =>
        `    <xhtml:link rel="alternate" hreflang="${language}" href="${href}"/>`
      ).join("\n");
      return `  <url>\n    <loc>${location}</loc>\n${links}\n  </url>`;
    }).join("\n");

    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries}\n</urlset>\n`;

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
