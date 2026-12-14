import { NotFoundCard } from "@/components/NotFoundCard";

/** A /sites/<id> (or its history) whose site is not in the catalog or the store. */
export default function SiteNotFound() {
  return <NotFoundCard title="Dive site not found" note="It may have been renamed or removed. Find it on the map or in the list." />;
}
