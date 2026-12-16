export function ExplainerPublicPreviewFooter({
  byline,
  publishedAt,
}: {
  byline: string | null;
  publishedAt: number;
}) {
  return (
    <footer className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line p-2 text-body-sm text-fg-muted">
      <span className="font-medium text-fg">Made with Sigo</span>
      {byline && (
        <span>
          <span aria-hidden="true">· </span>
          <span>By {byline}</span>
        </span>
      )}
      <span>
        ·{" "}
        {new Intl.DateTimeFormat("en-US", {
          dateStyle: "medium",
          timeZone: "UTC",
        }).format(publishedAt)}
      </span>
      <span className="md:ml-auto">Content is not verified by Sigo</span>
      <span>· Report</span>
    </footer>
  );
}
