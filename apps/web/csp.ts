/**
 * The Content Security Policy of a build: only this app and what the Google map needs
 * (developers.google.com/maps/documentation/javascript/content-security-policy). Google's script
 * adds its own inline styles.
 */
export const POLICY = {
  'default-src': "'none'",
  // The vector map is WebAssembly. Google's list also has 'unsafe-inline' and 'unsafe-eval', which
  // the map works without.
  'script-src': "'self' 'wasm-unsafe-eval' https://maps.googleapis.com",
  'style-src': "'self' 'unsafe-inline' https://fonts.googleapis.com",
  // 'self' for the bundled Plus Jakarta Sans files, fonts.gstatic.com for the Google map.
  'font-src': "'self' https://fonts.gstatic.com",
  // lh3.googleusercontent.com: place photos (D18), the one host seen in live Place Photos links.
  'img-src':
    "'self' data: https://*.googleapis.com https://*.gstatic.com https://lh3.googleusercontent.com",
  'connect-src': "'self' data: https://*.googleapis.com https://*.gstatic.com",
  'worker-src': 'blob:',
  'base-uri': "'none'",
  'form-action': "'self'",
} as const;
