import { isAxiosError } from "axios";
import { Megaphone } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCreateAdminEvent } from "@/shared/api/generated/endpoints";
import {
  announcementCreateMarkdownMax,
  announcementCreateTitleMax,
} from "@/shared/api/generated/schemas";
import {
  prepareAnnouncement,
  type AnnouncementErrors,
} from "@/shared/lib/prepareAnnouncement";
import { AnnouncementContent } from "@/shared/ui/brand/AnnouncementContent";

type PublishResult = "published" | "failed" | "uncertain" | null;

export function AnnouncementComposer() {
  const { t } = useTranslation("admin");
  const mutation = useCreateAdminEvent();
  const publishLock = useRef(false);
  const focusInvalidField = useRef<"title" | "markdown" | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const markdownRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const formId = useId();
  const titleId = `${formId}-title`;
  const titleHintId = `${formId}-title-hint`;
  const titleErrorId = `${formId}-title-error`;
  const markdownId = `${formId}-markdown`;
  const markdownHintId = `${formId}-markdown-hint`;
  const markdownErrorId = `${formId}-markdown-error`;
  const previewHeadingId = `${formId}-preview-heading`;
  const previewHintId = `${formId}-preview-hint`;
  const [title, setTitle] = useState("");
  const [markdown, setMarkdown] = useState("");
  const [fieldErrors, setFieldErrors] = useState<AnnouncementErrors>({});
  const [result, setResult] = useState<PublishResult>(null);
  const titleError = fieldErrors.title === "required"
    ? t("announcements.titleRequired")
    : fieldErrors.title === "tooLong"
      ? t("announcements.titleTooLong", {
        max: announcementCreateTitleMax,
      })
      : null;
  const markdownError = fieldErrors.markdown === "required"
    ? t("announcements.bodyRequired")
    : fieldErrors.markdown === "tooLong"
      ? t("announcements.bodyTooLong", {
        max: announcementCreateMarkdownMax,
      })
      : null;
  const previewTitle = title.trim();
  const previewMarkdown = markdown.trim();

  useEffect(() => {
    const invalidField = focusInvalidField.current;
    if (invalidField === "title") {
      titleRef.current?.focus();
    } else if (invalidField === "markdown") {
      markdownRef.current?.focus();
    }

    focusInvalidField.current = null;
  }, [fieldErrors]);

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && (publishLock.current || mutation.isPending)) {
      return;
    }

    if (nextOpen && result === "published") {
      setResult(null);
    }

    setOpen(nextOpen);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      publishLock.current ||
      mutation.isPending ||
      result === "published"
    ) {
      return;
    }

    const prepared = prepareAnnouncement(title, markdown);
    if (!prepared.ok) {
      focusInvalidField.current = prepared.errors.title ? "title" : "markdown";
      setFieldErrors(prepared.errors);
      setResult(null);
      return;
    }

    publishLock.current = true;
    setFieldErrors({});
    setResult(null);

    try {
      await mutation.mutateAsync({
        data: prepared.data,
      });
      setTitle("");
      setMarkdown("");
      setResult("published");
    } catch (error) {
      const requestWasRejected =
        isAxiosError(error) &&
        error.response !== undefined &&
        error.response.status >= 400 &&
        error.response.status < 500;
      setResult(requestWasRejected ? "failed" : "uncertain");
    } finally {
      publishLock.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={mutation.isPending}
        >
          <Megaphone aria-hidden="true" />
          {t("announcements.open")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("announcements.heading")}</DialogTitle>
          <DialogDescription>
            {t("announcements.description")}
          </DialogDescription>
        </DialogHeader>

        <form
          id={formId}
          className="space-y-5"
          aria-busy={mutation.isPending}
          noValidate
          onSubmit={handleSubmit}
        >
          <div className="grid gap-6 md:grid-cols-2">
            <div className="min-w-0 space-y-5">
              <div className="space-y-2">
                <Label htmlFor={titleId}>{t("announcements.titleLabel")}</Label>
                <Input
                  ref={titleRef}
                  id={titleId}
                  name="title"
                  type="text"
                  required
                  value={title}
                  placeholder={t("announcements.titlePlaceholder")}
                  disabled={mutation.isPending}
                  aria-invalid={titleError ? "true" : undefined}
                  aria-describedby={titleError
                    ? `${titleHintId} ${titleErrorId}`
                    : titleHintId}
                  onChange={(event) => {
                    setTitle(event.currentTarget.value);
                    setFieldErrors((current) => ({
                      ...current,
                      title: undefined,
                    }));
                    setResult(null);
                  }}
                />
                <p className="text-sm text-muted-foreground" id={titleHintId}>
                  {t("announcements.titleHint", {
                    max: announcementCreateTitleMax,
                  })}
                </p>
                {titleError && (
                  <p
                    className="text-sm text-destructive"
                    id={titleErrorId}
                  >
                    {titleError}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor={markdownId}>{t("announcements.bodyLabel")}</Label>
                <textarea
                  ref={markdownRef}
                  id={markdownId}
                  className="flex min-h-40 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:text-sm"
                  name="markdown"
                  required
                  rows={6}
                  value={markdown}
                  placeholder={t("announcements.bodyPlaceholder")}
                  disabled={mutation.isPending}
                  aria-invalid={markdownError ? "true" : undefined}
                  aria-describedby={markdownError
                    ? `${markdownHintId} ${markdownErrorId}`
                    : markdownHintId}
                  onChange={(event) => {
                    setMarkdown(event.currentTarget.value);
                    setFieldErrors((current) => ({
                      ...current,
                      markdown: undefined,
                    }));
                    setResult(null);
                  }}
                />
                <p className="text-sm text-muted-foreground" id={markdownHintId}>
                  {t("announcements.bodyHint", {
                    max: announcementCreateMarkdownMax,
                  })}
                </p>
                {markdownError && (
                  <p
                    className="text-sm text-destructive"
                    id={markdownErrorId}
                  >
                    {markdownError}
                  </p>
                )}
              </div>
            </div>

            <section
              className="min-w-0 space-y-3 break-words"
              aria-labelledby={previewHeadingId}
              aria-describedby={previewHintId}
            >
              <h3 className="text-sm font-semibold" id={previewHeadingId}>
                {t("announcements.previewLabel")}
              </h3>
              <p className="text-sm text-muted-foreground" id={previewHintId}>
                {t("announcements.previewHint")}
              </p>
              {previewTitle || previewMarkdown ? (
                <div className="min-w-0 break-words">
                  <AnnouncementContent
                    title={previewTitle}
                    markdown={previewMarkdown}
                  />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("announcements.previewEmpty")}
                </p>
              )}
            </section>
          </div>

          {mutation.isPending && (
            <p className="text-sm text-muted-foreground" role="status">
              {t("announcements.publishing")}
            </p>
          )}
          {result === "failed" && (
            <p className="text-sm text-destructive" role="alert">
              {t("announcements.publishFailed")}
            </p>
          )}
          {result === "uncertain" && (
            <p className="text-sm text-destructive" role="alert">
              {t("announcements.publishUncertain")}
            </p>
          )}
          {result === "published" && (
            <p className="text-sm" role="status">
              {t("announcements.published")}
            </p>
          )}

          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                disabled={mutation.isPending}
              >
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={mutation.isPending || result === "published"}
            >
              {t("announcements.publish")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
