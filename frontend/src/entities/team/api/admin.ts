import {
  createAdminTeam as createAdminTeamRequest,
  activateAdminTeams as activateAdminTeamsRequest,
  deactivateAdminTeams as deactivateAdminTeamsRequest,
  deleteAdminTeam as deleteAdminTeamRequest,
  getAdminTeam as getAdminTeamRequest,
  getAdminTeams as getAdminTeamsRequest,
  updateAdminTeam as updateAdminTeamRequest,
} from "@/shared/api/generated/endpoints";
import type { TeamDraft } from "@/entities/team/model/types";

export async function fetchTeamsAdmin(signal?: AbortSignal) {
  return getAdminTeamsRequest(signal);
}

export async function activateTeamsAdmin(ids: string[]) {
  return activateAdminTeamsRequest({
    ids
  });
}

export async function deactivateTeamsAdmin(ids: string[]) {
  return deactivateAdminTeamsRequest({
    ids
  });
}

export async function fetchTeamAdmin(id: string, signal?: AbortSignal) {
  return getAdminTeamRequest(id, signal);
}

export async function createTeamAdmin(payload: Omit<TeamDraft, "id">) {
  return createAdminTeamRequest(payload);
}

export async function updateTeamAdmin(
  id: string,
  payload: Omit<TeamDraft, "id"> & {
    version: string
  },
) {
  return updateAdminTeamRequest(id, payload);
}

export async function deleteTeamAdmin(id: string) {
  return deleteAdminTeamRequest(id);
}
