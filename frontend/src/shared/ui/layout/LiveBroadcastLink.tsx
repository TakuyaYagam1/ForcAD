import { Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

export function LiveBroadcastLink() {
  const { t } = useTranslation("shell");
  return (
    <Link
      to="/live/screen/1?view=standings"
      className="header-live-screen"
      aria-label={t("liveScreen")}
      title={t("liveScreen")}
    >
      <Radio aria-hidden="true" focusable="false" />
    </Link>
  );
}
