import type { Metadata } from "next";
import AdminClient from "./admin-client";

export const metadata: Metadata = {
  title: "Credits admin · Polyagent",
  description: "Polyagent credits admin: outstanding and spent balances, credited totals, treasury balances, and payments.",
  alternates: { canonical: "https://polyagent.cloud/credits/admin" },
  robots: { index: false, follow: false },
};

/** Admin page (credits v1). Only emails in POLYAGENT_CREDITS_ADMIN_EMAILS can use it; others get 404. */
export default function AdminPage() {
  return (
    <main className="prose">
      <h1>Credits admin</h1>
      <p>
        Outstanding is the OpenAI usage still owed to people, at the marked-up rate. Spent is
        usage the hosted proxy already consumed. Trial and bonus cents are outstanding with
        no matching deposit. The treasury balances are live token balances — they fall after
        the operator withdraws to buy OpenAI usage. This page never moves funds.
      </p>
      <AdminClient />
    </main>
  );
}
