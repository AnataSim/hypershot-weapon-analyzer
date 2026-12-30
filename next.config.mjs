/** @type {import('next').NextConfig} */
const isDevProxy = process.env.NEXT_DEV_PROXY === "1";
const isVercel = process.env.VERCEL === "1";

const nextConfig = isDevProxy
  ? {
      images: { unoptimized: true },
      async rewrites() {
        return [
          {
            source: "/api/:path*",
            destination: "http://127.0.0.1:8080/api/:path*"
          }
        ];
      }
    }
  : isVercel
    ? {
        images: { unoptimized: true }
      }
    : {
        output: "export",
        images: { unoptimized: true }
      };

export default nextConfig;
