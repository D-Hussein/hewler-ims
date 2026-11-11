// Deployment configuration for the browser code. On the web the API is on the same
// origin, so this stays empty. The Android app build (mobile/) overwrites this file in
// its bundled copy with the server's address, e.g.:
//   window.HEWLER_API_ORIGIN = "https://ims.example.org";
window.HEWLER_API_ORIGIN = window.HEWLER_API_ORIGIN || "";
