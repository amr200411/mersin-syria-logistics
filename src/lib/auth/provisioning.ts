import type { SupabaseClient } from "@supabase/supabase-js";
import { AuthzError } from "./errors";
import type { AuthContext, UserProfile } from "./session";
import type { CreateUserInput, UpdateUserInput } from "./validation";

const USER_SELECT_COLUMNS =
  "id, email, full_name, role, preferred_language, is_active, last_login_at";

function assertSystemAdminAal2Context(ctx: AuthContext): void {
  if (!ctx.profile.is_active) {
    throw new AuthzError(403, "ACCOUNT_INACTIVE", "Admin account is inactive.");
  }
  if (ctx.role !== "system_admin") {
    throw new AuthzError(
      403,
      "FORBIDDEN",
      "Only system_admin may provision or manage user profiles.",
    );
  }
  if (ctx.aal !== "aal2") {
    throw new AuthzError(
      403,
      "MFA_VERIFICATION_REQUIRED",
      "AAL2 multi-factor authentication is required for user administration.",
    );
  }
}

export async function listUsersAsAdmin(
  ctx: AuthContext,
): Promise<UserProfile[]> {
  assertSystemAdminAal2Context(ctx);

  const { data, error } = await ctx.supabase
    .from("users")
    .select(USER_SELECT_COLUMNS)
    .order("created_at", { ascending: true })
    .returns<UserProfile[]>();

  if (error || !data) {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Unable to list application user profiles.",
    );
  }

  return data;
}

/**
 * Provisions a new Supabase Auth user (server-only Admin API) and creates the
 * corresponding `public.users` profile using the AAL2 `system_admin`'s RLS session.
 * Rolls back the Auth user on profile failure and surfaces rollback failures explicitly.
 */
export async function provisionUserAsAdmin(
  ctx: AuthContext,
  adminClient: SupabaseClient,
  input: CreateUserInput,
): Promise<UserProfile> {
  assertSystemAdminAal2Context(ctx);

  const { data: createdAuth, error: authError } =
    await adminClient.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      ...(input.isActive ? {} : { ban_duration: "876000h" }),
    });

  if (authError || !createdAuth?.user) {
    const status = authError?.status === 422 ? 409 : 400;
    const code = status === 409 ? "CONFLICT" : "VALIDATION_ERROR";
    throw new AuthzError(
      status,
      code,
      "Unable to create authentication user for the provided email.",
    );
  }

  const createdUserId = createdAuth.user.id;

  const { data: profile, error: profileError } = await ctx.supabase
    .from("users")
    .insert({
      id: createdUserId,
      email: input.email,
      full_name: input.fullName,
      role: input.role,
      preferred_language: input.preferredLanguage,
      is_active: input.isActive,
    })
    .select(USER_SELECT_COLUMNS)
    .single<UserProfile>();

  if (profileError || !profile) {
    let rollbackFailed = false;
    try {
      const { error: rollbackError } =
        await adminClient.auth.admin.deleteUser(createdUserId);
      if (rollbackError) {
        rollbackFailed = true;
      }
    } catch {
      rollbackFailed = true;
    }

    if (rollbackFailed) {
      console.error(
        "[provisioning] Profile insert failed and Auth user rollback failed for userId:",
        createdUserId,
      );
      throw new AuthzError(
        500,
        "INTERNAL_ERROR",
        "User profile creation failed and authentication user cleanup failed; administrator cleanup is required.",
      );
    }

    if (profileError?.code === "23505") {
      throw new AuthzError(
        409,
        "CONFLICT",
        "An application profile with this email already exists.",
      );
    }

    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "Unable to create application user profile.",
    );
  }

  return profile;
}

/**
 * Updates an existing `public.users` profile as an AAL2-verified `system_admin`,
 * syncs Supabase Auth ban status when `isActive` changes, and reverts the DB
 * status change if Auth synchronization fails.
 */
export async function updateUserAsAdmin(
  ctx: AuthContext,
  adminClient: SupabaseClient,
  targetUserId: string,
  input: UpdateUserInput,
): Promise<UserProfile> {
  assertSystemAdminAal2Context(ctx);

  const { data: existing, error: fetchError } = await ctx.supabase
    .from("users")
    .select(USER_SELECT_COLUMNS)
    .eq("id", targetUserId)
    .maybeSingle<UserProfile>();

  if (fetchError) {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Unable to load target user profile.",
    );
  }

  if (!existing) {
    throw new AuthzError(404, "NOT_FOUND", "Target user profile not found.");
  }

  const patch: Record<string, unknown> = {};
  if (input.fullName !== undefined) {
    patch.full_name = input.fullName;
  }
  if (input.role !== undefined) {
    patch.role = input.role;
  }
  if (input.preferredLanguage !== undefined) {
    patch.preferred_language = input.preferredLanguage;
  }
  if (input.isActive !== undefined) {
    patch.is_active = input.isActive;
  }

  const { data: updated, error: updateError } = await ctx.supabase
    .from("users")
    .update(patch)
    .eq("id", targetUserId)
    .select(USER_SELECT_COLUMNS)
    .maybeSingle<UserProfile>();

  if (updateError) {
    if (updateError.code === "23514") {
      throw new AuthzError(
        409,
        "CONFLICT",
        "Cannot demote or deactivate the last active system_admin.",
      );
    }
    if (updateError.code === "42501") {
      throw new AuthzError(
        403,
        "FORBIDDEN",
        "Not authorized to modify this user profile.",
      );
    }
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "Unable to update user profile.",
    );
  }

  if (!updated) {
    throw new AuthzError(404, "NOT_FOUND", "Target user profile not found.");
  }

  if (
    input.isActive !== undefined &&
    input.isActive !== existing.is_active
  ) {
    let authSyncFailed = false;
    try {
      const { error: banError } = await adminClient.auth.admin.updateUserById(
        targetUserId,
        {
          ban_duration: input.isActive ? "none" : "876000h",
        },
      );
      if (banError) {
        authSyncFailed = true;
      }
    } catch {
      authSyncFailed = true;
    }

    if (authSyncFailed) {
      let revertFailed = false;
      try {
        const { error: revertError } = await ctx.supabase
          .from("users")
          .update({ is_active: existing.is_active })
          .eq("id", targetUserId)
          .select(USER_SELECT_COLUMNS)
          .maybeSingle<UserProfile>();
        if (revertError) {
          revertFailed = true;
        }
      } catch {
        revertFailed = true;
      }

      if (revertFailed) {
        console.error(
          "[provisioning] Auth ban sync failed and profile is_active revert failed for userId:",
          targetUserId,
        );
        throw new AuthzError(
          500,
          "INTERNAL_ERROR",
          "Profile status updated, but authentication lock state sync and automatic rollback failed; administrator intervention is required.",
        );
      }

      throw new AuthzError(
        500,
        "INTERNAL_ERROR",
        "Failed to synchronize authentication lock state; profile activation change was reverted.",
      );
    }
  }

  return updated;
}
