import { api } from "@/shared/lib/axios";

const transferTimeout = 10 * 60 * 1000;

export async function downloadGameBackup(name: string): Promise<void> {
  const slug = name.trim() || "event";
  const { data, headers } = await api.get<Blob>("/admin/backup/export/", {
    params: {
      name: slug,
    },
    responseType: "blob",
    timeout: transferTimeout,
  });

  const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
  const disposition = headers["content-disposition"];
  const filename = typeof disposition === "string"
    ? /^attachment; filename="(forcad-[a-zA-Z0-9_-]+\.tar\.gz)"$/.exec(disposition)?.[1]
    : undefined;

  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename ?? `forcad-${slug}-${timestamp}Z.tar.gz`;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
