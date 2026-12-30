/** @type {import('next').NextConfig} */
const isDevProxy = process.env.NEXT_DEV_PROXY === "1";

const nextConfig = {
  images: { unoptimized: true },
  ...(isDevProxy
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
