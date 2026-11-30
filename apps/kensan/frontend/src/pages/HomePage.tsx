import { Navigate, useLocation } from "react-router-dom";
import { WatchPage } from "./WatchPage";

export function HomePage() {
  const { hash, search } = useLocation();
  if (hash.startsWith("#project-")) return <Navigate replace to={`/portfolio${search}${hash}`} />;
  return <WatchPage />;
}
