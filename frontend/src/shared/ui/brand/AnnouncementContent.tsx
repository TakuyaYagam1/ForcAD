export function AnnouncementContent({
  title,
  markdown,
  author,
}: {
  title: string;
  markdown: string;
  author?: string;
}) {
  return (
    <div className="event-announcement">
      <strong>{title}</strong>
      <p>{markdown}</p>
      {author && <small>{author}</small>}
    </div>
  );
}
