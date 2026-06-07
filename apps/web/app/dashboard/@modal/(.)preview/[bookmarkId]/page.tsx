"use client";

import { use } from "react";
import { useRouter } from "next/navigation";
import DashboardPreviewModal from "@/components/dashboard/preview/DashboardPreviewModal";

export default function BookmarkPreviewPage(props: {
  params: Promise<{ bookmarkId: string }>;
}) {
  const params = use(props.params);
  const router = useRouter();

  return (
    <DashboardPreviewModal
      bookmarkId={params.bookmarkId}
      source="slot"
      onClose={() => router.back()}
    />
  );
}
