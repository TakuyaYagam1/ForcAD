import { Button } from "@/components/ui/button";
import { brand } from "@/app/config/brand";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { TeamDraft } from "@/entities/team/model/types";
import { MAX_TEAM_NAME_LENGTH } from "@/shared/lib/adminValidation";
import { countryNames } from "@/shared/lib/teamCountry";
import { TeamAvatar } from "@/shared/ui/brand/TeamAvatar";
import { useRef, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

type TeamFieldChange = <Field extends keyof TeamDraft>(
  field: Field,
  value: TeamDraft[Field],
) => void;

interface TeamFormProps {
  team: TeamDraft;
  isCreate: boolean;
  saving: boolean;
  reloading: boolean;
  staleVersion: boolean;
  canSave: boolean;
  onChange: TeamFieldChange;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

export function TeamForm({
  team,
  isCreate,
  saving,
  reloading,
  staleVersion,
  canSave,
  onChange,
  onSubmit,
  onCancel,
}: TeamFormProps) {
  const { t } = useTranslation("admin");
  const isNpc = team.kind === "npc";
  const usesCountryName = brand.countryNames && !isNpc;
  const logoInput = useRef<HTMLInputElement>(null);
  return (
    <form onSubmit={onSubmit} noValidate>
      <Card className="admin-form admin-form--editor !p-0">
        <CardHeader>
          <CardTitle className="break-words text-lg leading-snug text-slate-100">
            {isCreate
              ? t("team.newTitle")
              : t("team.existingTitle", {
                name: team.name,
                id: team.id ?? "-"
              })}
          </CardTitle>
          <CardDescription className="text-sm text-slate-400">
            {t("team.formDescription")}
          </CardDescription>
        </CardHeader>

        <CardContent className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="kind">{t("team.kind")}</Label>
            <select
              id="kind"
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              value={team.kind}
              disabled={saving || reloading || !isCreate}
              aria-describedby="kind-help"
              onChange={(event) => {
                return onChange("kind", event.target.value as TeamDraft["kind"])
              }}
            >
              <option value="player">{t("team.kindPlayer")}</option>
              <option value="npc">{t("team.kindNpc")}</option>
            </select>
            <p id="kind-help" className="text-sm text-slate-400">
              {t("team.npcDescription")}
            </p>
          </div>

          <div className="logo-preview md:col-span-2">
            <TeamAvatar
              name={team.name || t("common.team")}
              src={team.logo_path}
              countryMode={usesCountryName}
              size="large"
              showFallbackIcon
            />
            <p>
              {t(usesCountryName ? "team.flagPreview" : "team.logoPreview")}
              <br />
              {t(usesCountryName ? "team.flagInstructions" : "team.logoInstructions")}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="name">{t(usesCountryName ? "team.country" : "team.name")}</Label>
            <Input
              disabled={saving || reloading || isNpc}
              id="name"
              required
              maxLength={MAX_TEAM_NAME_LENGTH}
              value={team.name}
              list={usesCountryName ? "country-names" : undefined}
              aria-describedby={usesCountryName ? "country-name-help" : undefined}
              onChange={(event) => {
                return onChange("name", event.target.value)
              }}
            />
            {usesCountryName && (
              <>
                <datalist id="country-names">
                  {countryNames.map((name) => <option key={name} value={name} />)}
                </datalist>
                <p id="country-name-help" className="text-sm text-slate-400">{t("team.countryHelp")}</p>
              </>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="ip">{t("team.ip")}</Label>
            <Input
              disabled={saving || reloading}
              id="ip"
              required
              value={team.ip}
              onChange={(event) => {
                return onChange("ip", event.target.value)
              }}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="token">
              {t("team.token")}{isCreate ? ` ${t("team.serverCreatesToken")}` : ""}
            </Label>
            <Input
              disabled={saving || reloading || (isNpc && !isCreate)}
              id="token"
              readOnly={isCreate}
              placeholder={isCreate ? t("team.tokenPlaceholder") : ""}
              maxLength={16}
              value={team.token}
              onChange={(event) => {
                return onChange("token", event.target.value)
              }}
            />
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="logo_path">{t(usesCountryName ? "team.flagOverride" : "team.logoUrl")}</Label>
              {usesCountryName && team.logo_path.trim() && (
                <Button type="button" size="sm" variant="outline" disabled={saving || reloading}
                  onClick={() => {
                    onChange("logo_path", "");
                    logoInput.current?.focus();
                  }}>
                  {t("team.useCountryFlag")}
                </Button>
              )}
            </div>
            <Input
              disabled={saving || reloading || isNpc}
              id="logo_path"
              ref={logoInput}
              placeholder={t(usesCountryName ? "team.flagPlaceholder" : "team.logoPlaceholder")}
              value={team.logo_path}
              onChange={(event) => {
                return onChange("logo_path", event.target.value)
              }}
            />
          </div>

          <div className="flex flex-wrap gap-4 md:col-span-2">
            <label className="flex items-center gap-2 text-xs text-slate-200">
              <Checkbox
                disabled={saving || reloading || isNpc}
                checked={team.highlighted}
                onCheckedChange={(value) => {
                  return onChange("highlighted", Boolean(value))
                }
                }
              />
              {t("team.highlight")}
            </label>

            <label className="flex items-center gap-2 text-xs text-slate-200">
              <Checkbox
                disabled={saving || reloading || (isNpc && isCreate)}
                checked={team.active}
                onCheckedChange={(value) => {
                  return onChange("active", Boolean(value))
                }}
              />
              {t("team.active")}
            </label>
          </div>
        </CardContent>

        <CardFooter className="form-actions mx-6">
          <Button
            type="button"
            variant="outline"
            disabled={saving || reloading}
            onClick={onCancel}
          >
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={saving || reloading || staleVersion || !canSave}>
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </CardFooter>
      </Card>
    </form>
  );
}
