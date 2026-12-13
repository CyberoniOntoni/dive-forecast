import { NotFoundCard } from "@/components/NotFoundCard";

/** Any missing page; /sites/<id> has its own, which names the dive site. */
export default function NotFound() {
  return <NotFoundCard title="Page not found" note="The link may be old or mistyped." />;
}
