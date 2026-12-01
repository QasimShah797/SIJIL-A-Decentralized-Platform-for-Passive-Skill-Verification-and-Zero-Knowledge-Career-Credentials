import { Link } from "react-router-dom";
import { AuthEntryLayout } from "@/components/auth/AuthEntryLayout";

export default function RecruiterRegistration() {
  return (
    <AuthEntryLayout>
      <section className="space-y-4 rounded-2xl border bg-card p-6">
        <h1 className="text-2xl font-semibold text-sijil-blue">Recruiter registration</h1>
        <p className="text-sm text-muted-foreground">
          Ask your SIJIL administrator to provision a recruiter account. You can use your previous email address.
        </p>
        <Link to="/login/recruiter" className="inline-block text-sm font-medium text-primary hover:underline">
          Recruiter sign in
        </Link>
      </section>
    </AuthEntryLayout>
  );
}
