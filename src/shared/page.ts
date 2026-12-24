import type { Locale } from './messages'
import type { Layout } from './protocol'

/** Cytoscape adds a <style> element unless one with this ID exists; under our CSP it would be blocked. */
const CYTOSCAPE_STYLE_ID = '__________cytoscape_stylesheet'

export interface PageOptions {
  /** Content security policy sources for scripts, styles and requests. */
  scriptSrc: string
  styleSrc: string
  connectSrc: string
  scriptUri: string
  styleUri: string
  nonce: string
  locale: Locale
  layout?: Layout
}

/** The page of the map view. Everything visible is filled in by the script, as text. */
export function pageHtml(o: PageOptions): string {
  const csp = `default-src 'none'; script-src ${o.scriptSrc}; style-src ${o.styleSrc}; connect-src ${o.connectSrc}; img-src data:`
  return `<!doctype html>
<html lang="${o.locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CELLAXON Code Map</title>
<link rel="stylesheet" id="${CYTOSCAPE_STYLE_ID}" href="${o.styleUri}">
</head>
<body${o.layout ? ` data-dock="${o.layout.dock}" data-closed="${o.layout.closed}"` : ''}>
<div id="app"></div>
<script nonce="${o.nonce}" src="${o.scriptUri}"></script>
</body>
</html>
`
}
