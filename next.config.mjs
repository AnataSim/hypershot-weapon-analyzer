/** @type {import('next').NextConfig} */
const useRustProxy = process.env.USE_RUST_SERVER_PROXY === "1";

const nextConfig = {
  images: { unoptimized: true },
  serverExternalPackages: ["tesseract.js", "sharp"],
  outputFileTracingIncludes: {
    "/api/analyze-image": [
      "./node_modules/tesseract.js/**/*",
      "./node_modules/tesseract.js-core/**/*"
    ]
  },
  ...(useRustProxy
    ? {
        async rewrites() {
          return [
            {
              source: "/api/weapon-image",
              destination: "http://127.0.0.1:8080/api/weapon-image"
            },
            {
              source: "/api/weapon-images/sync",
              destination: "http://127.0.0.1:8080/api/weapon-images/sync"
            },
            {
              source: "/api/analyze-image",
              destination: "http://127.0.0.1:8080/api/analyze-image"
            }
          ];
        }
      }
    : {})
};

export default nextConfig;
