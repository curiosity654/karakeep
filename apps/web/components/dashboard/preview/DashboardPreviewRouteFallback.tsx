"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";

import DashboardPreviewModal from "./DashboardPreviewModal";

function hasMountedPreview() {
  const roots = document.querySelectorAll("[data-bookmark-preview-root]");
  return Array.from(roots).some(
    (root) => !root.closest("[data-bookmark-preview-route-fallback]"),
  );
}

export default function DashboardPreviewRouteFallback() {
  const pathname = usePathname();
  const router = useRouter();
  const [shouldRender, setShouldRender] = useState(false);

  const bookmarkId = useMemo(() => {
    const match = pathname.match(/^\/dashboard\/preview\/([^/]+)$/);
    return match ? decodeURIComponent(match[1]) : null;
  }, [pathname]);

  useEffect(() => {
    if (!bookmarkId) {
      setShouldRender(false);
      return;
    }

    const updateShouldRender = () => {
      setShouldRender(!hasMountedPreview());
    };

    updateShouldRender();

    const observer = new MutationObserver(updateShouldRender);
    observer.observe(document.body, { childList: true, subtree: true });

    return () => observer.disconnect();
  }, [bookmarkId]);

  if (!bookmarkId || !shouldRender) {
    return null;
  }

  return (
    <DashboardPreviewModal
      bookmarkId={bookmarkId}
      source="fallback"
      onClose={() => router.back()}
    />
  );
}
