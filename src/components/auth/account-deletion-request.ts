import { apiRequest, isApiEnabled } from "@/services/api/client";

export function accountDeletionApiEnabled(): boolean {
  return isApiEnabled();
}

export async function requestAccountDeletion(body: {
  confirmation: "DELETE";
  password?: string;
}): Promise<unknown> {
  return apiRequest("/auth/account-deletion", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
