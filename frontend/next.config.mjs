/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // NEXT_DIST_DIR lets a second build (e.g. a check on another port) run without touching the .next the demo server uses.
  distDir: process.env.NEXT_DIST_DIR || ".next",
};
export default nextConfig;
