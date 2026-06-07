"use client";

import { useState } from "react";
import BookmarkPreview from "@/components/dashboard/preview/BookmarkPreview";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VisuallyHidden } from "@radix-ui/react-visually-hidden";

export default function DashboardPreviewModal({
  bookmarkId,
  onClose,
  source,
}: {
  bookmarkId: string;
  onClose: () => void;
  source: "fallback" | "slot";
}) {
  const [open, setOpen] = useState(true);

  const setOpenWithClose = (value: boolean) => {
    setOpen(value);
    if (!value) {
      onClose();
    }
  };

  return (
    <div
      data-bookmark-preview-route-fallback={source === "fallback" || undefined}
    >
      <Dialog open={open} onOpenChange={setOpenWithClose}>
        <VisuallyHidden>
          <DialogHeader>
            <DialogTitle>Preview</DialogTitle>
          </DialogHeader>
        </VisuallyHidden>
        <DialogContent
          className="h-[90%] max-w-[90%] overflow-hidden rounded-xl p-0"
          hideCloseBtn={true}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <BookmarkPreview
            bookmarkId={bookmarkId}
            onClose={() => setOpenWithClose(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
