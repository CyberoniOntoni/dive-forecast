"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PhotoPicker, settleUpload, uploadPhotos, type PickedPhoto } from "./PhotoPicker";

/** On the site page, for the diver who added the site: more photos, up to the site's limit. */
export function SitePhotoAdder({ siteId, room }: { siteId: string; room: number }) {
  const router = useRouter();
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function send() {
    setError(null);
    startTransition(async () => {
      const sent = await uploadPhotos(siteId, photos, (done) => setProgress(`Sending photo ${done + 1} of ${photos.length}…`));
      setProgress(null);
      setError(settleUpload(photos, sent));
      setPhotos(sent.unsent);
      if (sent.saved > 0) router.refresh();
    });
  }

  return (
    <div data-unsaved={photos.length > 0} className="flex flex-col gap-2">
      <PhotoPicker photos={photos} onChange={setPhotos} max={room} disabled={pending} label="Add your photos" onBusy={setPreparing} />
      {photos.length > 0 ? (
        <button
          type="button"
          onClick={send}
          disabled={pending || preparing}
          className="button-primary"
        >
          {pending ? (progress ?? "Sending…") : photos.length === 1 ? "Save photo" : `Save ${photos.length} photos`}
        </button>
      ) : null}
      {error ? <p className="text-sm text-outgoing">{error}</p> : null}
    </div>
  );
}
