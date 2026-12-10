import { clerkClient } from "@clerk/express";

const CLERK_USER_PAGE_SIZE = 50;

async function disableSelfDeletion(
  user: Awaited<ReturnType<typeof clerkClient.users.getUser>>,
): Promise<void> {
  if (user.deleteSelfEnabled === false) return;
  const updated = await clerkClient.users.updateUser(user.id, {
    deleteSelfEnabled: false,
  });
  if (updated.deleteSelfEnabled !== false) {
    throw new Error("Clerk did not confirm that self-service deletion was disabled.");
  }
}

export async function enforceClerkUserCannotDeleteSelf(userId: string): Promise<void> {
  try {
    const user = await clerkClient.users.getUser(userId);
    await disableSelfDeletion(user);
  } catch {
    throw new Error("Clerk account self-deletion could not be disabled.");
  }
}

export async function enforceExistingClerkUsersCannotDeleteSelf(): Promise<void> {
  let offset = 0;
  try {
    while (true) {
      const result = await clerkClient.users.getUserList({
        offset,
        limit: CLERK_USER_PAGE_SIZE,
        orderBy: "-created_at",
      });
      for (const user of result.data) {
        await disableSelfDeletion(user);
      }
      offset += result.data.length;
      if (result.data.length === 0 || offset >= result.totalCount) return;
    }
  } catch {
    throw new Error("Clerk self-deletion policy could not be enforced for all accounts.");
  }
}