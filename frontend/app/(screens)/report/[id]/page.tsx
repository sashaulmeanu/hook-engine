"use client";

import { useParams } from "next/navigation";
import { ReportView } from "@/components/press/ReportView";

export default function ReportPage() {
  const params = useParams<{ id: string }>();
  return <ReportView id={decodeURIComponent(params.id)} mode="report" />;
}
