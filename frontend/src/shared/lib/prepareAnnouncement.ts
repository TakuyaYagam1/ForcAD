import {
  announcementCreateMarkdownMax,
  announcementCreateTitleMax,
} from "@/shared/api/generated/schemas";

export type AnnouncementFieldError = "required" | "tooLong";

export interface AnnouncementErrors {
  title?: AnnouncementFieldError;
  markdown?: AnnouncementFieldError;
}

export type PreparedAnnouncementResult =
  | {
    ok: true;
    data: {
      title: string;
      markdown: string;
    };
  }
  | {
    ok: false;
    errors: AnnouncementErrors;
  };

function codePointCount(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    index += codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
    count += 1;
  }
  return count;
}

export function prepareAnnouncement(titleDraft: string, markdownDraft: string): PreparedAnnouncementResult {
  const title = titleDraft.trim();
  const markdown = markdownDraft.trim();
  const errors: AnnouncementErrors = {};

  if (!title) {
    errors.title = "required";
  } else if (codePointCount(title) > announcementCreateTitleMax) {
    errors.title = "tooLong";
  }

  if (!markdown) {
    errors.markdown = "required";
  } else if (codePointCount(markdown) > announcementCreateMarkdownMax) {
    errors.markdown = "tooLong";
  }

  if (errors.title || errors.markdown) {
    return {
      ok: false,
      errors,
    };
  }

  return {
    ok: true,
    data: {
      title,
      markdown,
    },
  };
}
