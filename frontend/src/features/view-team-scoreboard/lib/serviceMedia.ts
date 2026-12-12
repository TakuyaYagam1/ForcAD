// Import only hashed URLs. The selected video loads once its monitor is visible.
export const assets = import.meta.glob<string>("../media/*.{mp4,webp}", {
  eager: true,
  query: "?url",
  import: "default",
});
