import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AdminNotificationContext } from "./useAdminNotification";

interface AdminNotificationProviderProps {
  children: ReactNode;
}

const dismissAfterMs = 5_000;

export function AdminNotificationProvider({
  children,
}: AdminNotificationProviderProps) {
  const { t } = useTranslation("common");
  const [message, setMessage] = useState<{
    text: string
  } | null>(null);
  const notify = useCallback((text: string) => {
    setMessage({
      text,
    });
  }, []);

  useEffect(() => {
    if (!message) {
      return;
    }

    const timer = window.setTimeout(() => {
      setMessage((current) => {
        return current === message ? null : current;
      });
    }, dismissAfterMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [message]);

  return (
    <AdminNotificationContext.Provider value={notify}>
      {children}
      {message && (
        <div
          className="fixed right-4 top-24 z-[100] flex max-w-sm items-center gap-3 rounded-md border border-emerald-400/40 bg-slate-950 px-4 py-3 text-sm text-slate-100 shadow-lg max-[900px]:top-36"
          role="status"
          aria-live="polite"
          data-testid="admin-notification"
        >
          <span className="min-w-0 flex-1">{message.text}</span>
          <button
            type="button"
            className="rounded-sm p-1 text-slate-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            aria-label={t("dialog.close")}
            onClick={() => {
              setMessage(null);
            }}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </AdminNotificationContext.Provider>
  );
}

