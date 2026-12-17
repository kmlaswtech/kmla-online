import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listAdminMembers: vi.fn(),
  listAcceptedUsers: vi.fn(),
  listRoster: vi.fn(),
  recentError: new Error("recent"),
}));

vi.mock("~/features/admin", () => ({
  AdminReauthentication: () => null,
  AppAdminsScreen: () => null,
  GongangManagersScreen: () => null,
  getAdminErrorMessage: () => "요청 실패",
  isAdminAccessError: () => false,
  isRecentAdminAuthError: (error: unknown) => error === mocks.recentError,
  listAcceptedUsers: mocks.listAcceptedUsers,
  listAdminMembers: mocks.listAdminMembers,
  listRoster: mocks.listRoster,
  setAppAdmin: vi.fn(),
  setGongangManager: vi.fn(),
}));

vi.mock("~/features/auth", () => ({ reauthenticateWithPassword: vi.fn() }));

import { clientLoader as appAdminsLoader } from "~/routes/app/admin/app-admins";
import { clientLoader as gongangLoader } from "~/routes/app/admin/gongang-managers";

const roster = [
  { profile_id: 1, name: "김관리", is_app_admin: true },
  { profile_id: 2, name: "이후보", is_app_admin: false },
];

describe("admin candidate loaders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listRoster.mockResolvedValue(roster);
  });

  it("offers the whole roster as app admin candidates", async () => {
    mocks.listAdminMembers.mockResolvedValue([
      { profile_id: 1, is_app_admin: true },
    ]);

    const result = await appAdminsLoader();

    expect(result).toEqual({
      needsReauthentication: false,
      roster: [{ profile_id: 1, is_app_admin: true }],
      candidates: roster,
    });
    expect(mocks.listAdminMembers).toHaveBeenCalledWith(undefined, true);
  });

  it("asks for the password again even when the roster loads", async () => {
    mocks.listAdminMembers.mockRejectedValue(mocks.recentError);

    await expect(appAdminsLoader()).resolves.toEqual({
      needsReauthentication: true,
    });
  });

  it("offers the whole roster as gongang manager candidates", async () => {
    mocks.listAcceptedUsers.mockResolvedValue([
      { profile_id: 1, has_gongang_manage: true },
    ]);

    await expect(gongangLoader()).resolves.toEqual({
      managers: [{ profile_id: 1, has_gongang_manage: true }],
      candidates: roster,
    });
    expect(mocks.listAcceptedUsers).toHaveBeenCalledWith(undefined, true);
  });
});
