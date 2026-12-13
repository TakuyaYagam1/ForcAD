#!/usr/bin/env python3

from __future__ import annotations

import io
import re
import secrets
import sys
import tarfile
import time
from dataclasses import dataclass
from datetime import datetime

try:
    from .client import EVIDENCE_GRANT, Client, EvidenceDenied, Session
    from .client import uuid_field as _uuid
    from .protocol import (
        PLACE_FIELDS,
        TIMESTAMP,
        Arguments,
        Failure,
        State,
        Status,
    )
except ImportError:
    from client import EVIDENCE_GRANT, Client, EvidenceDenied, Session
    from client import uuid_field as _uuid
    from protocol import (
        PLACE_FIELDS,
        TIMESTAMP,
        Arguments,
        Failure,
        State,
        Status,
    )

_HEX_256 = re.compile(r"[0-9a-f]{64}\Z")
_CLAIM_DEFINITIONS = (
    {"name": "qualification", "value_type": "string", "visibility": "public"},
    {"name": "status", "value_type": "string", "visibility": "public"},
    {"name": "subject_kind", "value_type": "string", "visibility": "public"},
    {"name": "subject_id", "value_type": "string", "visibility": "private"},
    {"name": "evidence_policy", "value_type": "string", "visibility": "private"},
    {"name": "evidence_note", "value_type": "string", "visibility": "private"},
)
_PREVIEW_SAMPLE = b'{"name":"sample"}'


def run_put(client: Client, private: str, flag: str, place: int) -> State:
    if place not in PLACE_FIELDS:
        raise Failure(Status.CHECK_FAILED, "Checker invocation failed", "run_put - invalid place")
    if place == 1:
        owner = _create_identity(client)
        organization_id = _create_organization(client, owner.session)
        holder = _create_identity(client)
        schema_id, schema_name = _create_qualification_schema(client, owner.session, organization_id)
        credential_id = _issue_credential(
            client,
            owner.session,
            organization_id,
            schema_id,
            schema_name,
            holder,
            flag,
        )
        state = State(1, holder.username, holder.password, credential_id)
    else:
        owner = _create_identity(client)
        portfolio_id = _create_portfolio(client, owner.session, flag)
        state = State(2, owner.username, owner.password, portfolio_id)
    _read_flag(client, state, flag, False)
    return state


def run_get(client: Client, raw_state: str, flag: str, place: int) -> str:
    state = State.decode(raw_state, place)
    _read_flag(client, state, flag, True)
    return state.object_id


def run_check(client: Client) -> None:
    health = client.request_json("GET", "/healthz", 200)
    _shape(health, {"status"})
    _equal(health, "status", "ok", "health response")

    owner = _create_identity(client)
    session = owner.session
    me = client.request_json("GET", "/api/v1/me", 200, session=session)
    _user(me, owner.user_id, owner.username)
    old_refresh = session.refresh_token
    client.refresh(session)
    client.request_json("POST", "/api/v1/auth/refresh", 401, cookie=old_refresh)
    me = client.request_json("GET", "/api/v1/me", 200, session=session)
    _user(me, owner.user_id, owner.username)

    organization_id = _create_organization(client, session)
    holder = _create_identity(client)
    invitation = client.request_json(
        "POST",
        f"/api/v1/organizations/{organization_id}/invitations",
        201,
        {"role": "issuer"},
        session=session,
    )
    _invitation(invitation, organization_id, "issuer")
    membership = client.request_json(
        "POST",
        "/api/v1/invitations/accept",
        200,
        {"token": invitation["token"]},
        session=holder.session,
    )
    _shape(membership, {"organization_id", "organization_name", "role"})
    _same(_uuid(membership, "organization_id"), organization_id, "accepted organization")
    _text(membership, "organization_name")
    _equal(membership, "role", "issuer", "accepted membership")
    member_list = client.request_json(
        "GET",
        f"/api/v1/organizations/{organization_id}/members?limit=100",
        200,
        session=session,
    )
    _members(member_list, organization_id, owner.user_id, holder.user_id)

    schema_id, schema_name = _create_qualification_schema(client, session, organization_id)
    credential_id = _issue_credential(
        client,
        session,
        organization_id,
        schema_id,
        schema_name,
        holder,
        "check-evidence",
    )
    public_credential = client.request_json("GET", f"/api/v1/credentials/{credential_id}", 200)
    _credential(
        public_credential,
        credential_id,
        schema_id,
        organization_id,
        schema_name,
        holder.user_id,
        "check-evidence",
    )
    _read_flag(client, State(1, holder.username, holder.password, credential_id), "check-evidence", False)

    portfolio_id = _create_portfolio(client, session, "check-private-message")
    archive, boundary = _portfolio_archive()
    package_body = (
        b"--" + boundary.encode("ascii") + b"\r\n"
        b'Content-Disposition: form-data; name="archive"; filename="sample.tar"\r\n'
        b"Content-Type: application/x-tar\r\n\r\n"
        + archive
        + b"\r\n--"
        + boundary.encode("ascii")
        + b"--\r\n"
    )
    imported = client.request_json(
        "POST",
        f"/api/v1/portfolios/{portfolio_id}/packages",
        201,
        session=session,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        raw_body=package_body,
        max_body_bytes=1048576,
    )
    _shape(imported, {"portfolio_id", "imported_at"})
    _same(_uuid(imported, "portfolio_id"), portfolio_id, "portfolio import")
    _timestamp(imported, "imported_at")
    preview = client.request_json(
        "POST",
        f"/api/v1/portfolios/{portfolio_id}/preview",
        200,
        session=session,
    )
    _shape(preview, {"sample"})
    if type(preview["sample"]) is not dict or preview["sample"] != {"name": "sample"}:
        _invalid("portfolio preview")
    private = client.request_json(
        "GET",
        f"/api/v1/portfolios/{portfolio_id}/private/recommendation",
        200,
        session=session,
    )
    _shape(private, {"holder_message"})
    _same(_text(private, "holder_message"), "check-private-message", "portfolio message")


def _read_flag(client: Client, state: State, flag: str, stored: bool) -> None:
    session = client.login(state.username, state.password, stored=stored)
    if state.place == 1:
        credential_id = state.object_id.lower()
        holder_proofs = []
        for name, expected in (("subject_id", session.user_id), ("evidence_policy", "holder")):
            data = client.request_json(
                "GET",
                f"/api/v1/credentials/{credential_id}/proofs/holder/{name}",
                200,
                session=session,
                stored=stored,
            )
            holder_proofs.append(_proof(data, credential_id, name, expected, stored))
        evidence = _read_evidence(client, session, credential_id, holder_proofs, stored)
        _same(_uuid(evidence, "credential_id", stored), credential_id, "credential evidence", stored)
        _same(_text(evidence, "evidence_note", stored), flag, "credential evidence", stored)
        _shape(evidence, {"credential_id", "evidence_note"}, stored=stored)
        return
    private = client.request_json(
        "GET",
        f"/api/v1/portfolios/{state.object_id.lower()}/private/recommendation",
        200,
        session=session,
        stored=stored,
    )
    _same(_text(private, "holder_message", stored), flag, "portfolio message", stored)
    _shape(private, {"holder_message"}, stored=stored)


def _read_evidence(client: Client, session: Session, credential_id: str, proofs: list[dict], stored: bool) -> dict:
    path = f"/api/v1/credentials/{credential_id}"
    renewed = False
    while True:
        grant = client.request_json(
            "POST", f"{path}/evidence-grants", 201, {"proofs": proofs}, session=session, stored=stored
        )
        _shape(grant, {"token", "credential_id", "expires_at"}, stored=stored)
        _same(_uuid(grant, "credential_id", stored), credential_id, "evidence grant", stored)
        token = grant["token"]
        if type(token) is not str or not EVIDENCE_GRANT.fullmatch(token):
            _invalid("evidence grant token", stored)
        _timestamp(grant, "expires_at", stored)
        try:
            return client.request_json(
                "GET", f"{path}/evidence", 200, session=session, stored=stored, headers={"X-Evidence-Grant": token}
            )
        except EvidenceDenied:
            if renewed:
                raise
            renewed = True


def _create_identity(client: Client) -> Identity:
    username = secrets.token_hex(12)
    password = secrets.token_urlsafe(32)
    user_id = client.register(username, password)
    session = client.login(username, password)
    _same(session.user_id, user_id, "registered identity")
    return Identity(username, password, user_id, session)


def _create_organization(client: Client, session: Session) -> str:
    name = "org-" + secrets.token_hex(12)
    data = client.request_json(
        "POST",
        "/api/v1/organizations",
        201,
        {"name": name},
        session=session,
    )
    _organization(data, name)
    return _uuid(data, "id")


def _create_qualification_schema(
    client: Client,
    session: Session,
    organization_id: str,
) -> tuple[str, str]:
    name = "Qualification " + secrets.token_hex(8)
    data = client.request_json(
        "POST",
        f"/api/v1/organizations/{organization_id}/qualification-schemas",
        201,
        {"name": name, "claims": list(_CLAIM_DEFINITIONS)},
        session=session,
    )
    _shape(data, {"id", "organization_id", "name", "claims", "created_at"})
    schema_id = _uuid(data, "id")
    _same(_uuid(data, "organization_id"), organization_id, "qualification schema")
    _same(_text(data, "name"), name, "qualification schema")
    _timestamp(data, "created_at")
    claims = data["claims"]
    if type(claims) is not list or len(claims) != len(_CLAIM_DEFINITIONS):
        _invalid("qualification schema claims")
    actual = {}
    for claim in claims:
        _shape(claim, {"name", "value_type", "visibility"})
        claim_name = _text(claim, "name", maximum=64)
        if claim_name in actual:
            _invalid("qualification schema claims")
        actual[claim_name] = {
            "name": claim_name,
            "value_type": _text(claim, "value_type", maximum=16),
            "visibility": _text(claim, "visibility", maximum=16),
        }
    if actual != {claim["name"]: claim for claim in _CLAIM_DEFINITIONS}:
        _invalid("qualification schema claims")
    return schema_id, name


def _issue_credential(
    client: Client,
    session: Session,
    organization_id: str,
    schema_id: str,
    schema_name: str,
    holder: Identity,
    evidence_note: str,
) -> str:
    data = client.request_json(
        "POST",
        f"/api/v1/organizations/{organization_id}/credentials",
        201,
        {
            "schema_id": schema_id,
            "holder_id": holder.user_id,
            "claims": {
                "status": "active",
                "subject_kind": "holder",
                "evidence_policy": "holder",
                "evidence_note": evidence_note,
            },
        },
        session=session,
    )
    credential_id = _uuid(data, "id")
    _credential(
        data,
        credential_id,
        schema_id,
        organization_id,
        schema_name,
        holder.user_id,
        evidence_note,
    )
    return credential_id


def _credential(
    data: dict,
    credential_id: str,
    schema_id: str,
    organization_id: str,
    schema_name: str,
    holder_id: str,
    evidence_note: str,
    stored: bool = False,
) -> None:
    _shape(
        data,
        {"id", "schema_id", "issuer_organization_id", "public_claims", "merkle_root", "signature", "issued_at"},
        stored=stored,
    )
    _same(_uuid(data, "id", stored), credential_id, "credential", stored)
    _same(_uuid(data, "schema_id", stored), schema_id, "credential", stored)
    _same(_uuid(data, "issuer_organization_id", stored), organization_id, "credential", stored)
    root = _text(data, "merkle_root", stored, 64)
    if not _HEX_256.fullmatch(root):
        _invalid("credential Merkle root", stored)
    _text(data, "signature", stored, 512)
    _timestamp(data, "issued_at", stored)
    public = data["public_claims"]
    expected = {"qualification": schema_name, "status": "active", "subject_kind": "holder"}
    if type(public) is not dict or public != expected:
        _invalid("credential public claims", stored)
    if holder_id == "" or evidence_note == "":
        _invalid("credential values", stored)


def _proof(
    data: dict,
    credential_id: str,
    claim_name: str,
    expected_value: str,
    stored: bool,
) -> dict:
    _shape(data, {"proof", "issuer_public_key"}, stored=stored)
    _text(data, "issuer_public_key", stored, 512)
    proof = data["proof"]
    fields = {"credential_id", "claim_name", "value", "value_type", "index", "root", "siblings", "signature"}
    _shape(proof, fields, stored=stored)
    _same(_uuid(proof, "credential_id", stored), credential_id, "holder proof", stored)
    _same(_text(proof, "claim_name", stored, 64), claim_name, "holder proof", stored)
    value = _uuid(proof, "value", stored) if claim_name == "subject_id" else _text(proof, "value", stored)
    _same(value, expected_value, "holder proof", stored)
    _same(_text(proof, "value_type", stored, 16), "string", "holder proof", stored)
    index = proof["index"]
    if type(index) is not int or not 0 <= index <= 31:
        _invalid("holder proof index", stored)
    root = _text(proof, "root", stored, 64)
    if not _HEX_256.fullmatch(root):
        _invalid("holder proof root", stored)
    siblings = proof["siblings"]
    if type(siblings) is not list or len(siblings) > 32:
        _invalid("holder proof siblings", stored)
    for sibling in siblings:
        if type(sibling) is not str or not _HEX_256.fullmatch(sibling):
            _invalid("holder proof sibling", stored)
    _text(proof, "signature", stored, 512)
    return proof


def _create_portfolio(client: Client, session: Session, holder_message: str) -> str:
    name = "Portfolio " + secrets.token_hex(8)
    data = client.request_json(
        "POST",
        "/api/v1/portfolios",
        201,
        {"name": name, "holder_message": holder_message},
        session=session,
    )
    _shape(data, {"id", "owner_user_id", "name", "created_at"})
    portfolio_id = _uuid(data, "id")
    _same(_uuid(data, "owner_user_id"), session.user_id, "portfolio owner")
    _same(_text(data, "name"), name, "portfolio name")
    _timestamp(data, "created_at")
    return portfolio_id


def _portfolio_archive() -> tuple[bytes, str]:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        entry = tarfile.TarInfo("sample.json")
        entry.size = len(_PREVIEW_SAMPLE)
        entry.mode = 0o600
        entry.mtime = int(time.time())
        archive.addfile(entry, io.BytesIO(_PREVIEW_SAMPLE))
    boundary = "skills" + secrets.token_hex(12)
    return buffer.getvalue(), boundary


def _organization(data: dict, expected_name: str) -> None:
    _shape(data, {"id", "name", "role", "created_at"})
    _uuid(data, "id")
    _same(_text(data, "name", maximum=128), expected_name, "organization name")
    _same(_text(data, "role", maximum=16), "owner", "organization role")
    _timestamp(data, "created_at")


def _invitation(data: dict, organization_id: str, role: str) -> None:
    _shape(data, {"id", "organization_id", "token", "role", "expires_at"})
    _uuid(data, "id")
    _same(_uuid(data, "organization_id"), organization_id, "invitation organization")
    _same(_text(data, "role", maximum=16), role, "invitation role")
    _text(data, "token", maximum=256, minimum=32)
    _timestamp(data, "expires_at")


def _members(data: dict, organization_id: str, owner_id: str, member_id: str) -> None:
    _shape(data, {"items"}, {"next_cursor"})
    items = data["items"]
    if type(items) is not list or len(items) > 100:
        _invalid("organization members")
    found = {}
    for member in items:
        _shape(member, {"user_id", "username", "role", "joined_at"})
        user_id = _uuid(member, "user_id")
        _text(member, "username", maximum=64)
        role = _text(member, "role", maximum=16)
        if role not in {"owner", "issuer", "member"} or user_id in found:
            _invalid("organization member")
        _timestamp(member, "joined_at")
        found[user_id] = role
    if found != {owner_id: "owner", member_id: "issuer"}:
        _invalid("organization membership")
    if "next_cursor" in data and (type(data["next_cursor"]) is not str or len(data["next_cursor"]) > 256):
        _invalid("organization members cursor")
    if organization_id == "":
        _invalid("organization members")


def _user(data: dict, user_id: str, username: str, stored: bool = False) -> None:
    _shape(data, {"id", "username"}, stored=stored)
    _same(_uuid(data, "id", stored), user_id, "user response", stored)
    _same(_text(data, "username", stored, 64), username, "user response", stored)


def _timestamp(data: dict, key: str, stored: bool = False) -> None:
    value = _text(data, key, stored, 40)
    if not TIMESTAMP.fullmatch(value):
        _invalid("timestamp", stored)
    try:
        datetime.fromisoformat(value)
    except ValueError:
        _invalid("timestamp", stored)


def _shape(
    data: object,
    required: set[str],
    optional: set[str] | None = None,
    stored: bool = False,
) -> None:
    if type(data) is not dict or not required.issubset(data):
        _invalid("missing response fields", stored)
    if any(key not in required and (optional is None or key not in optional) for key in data):
        _invalid("unexpected response fields")


def _text(data: dict, key: str, stored: bool = False, maximum: int = 4096, minimum: int = 1) -> str:
    value = data.get(key)
    if (
        type(value) is not str
        or not minimum <= len(value) <= maximum
        or any(0xD800 <= ord(char) <= 0xDFFF for char in value)
    ):
        _invalid("text value", stored)
    return value


def _same(actual: object, expected: object, context: str, stored: bool = False) -> None:
    if type(actual) is not type(expected) or actual != expected:
        _invalid(context, stored)


def _equal(data: dict, key: str, expected: object, context: str, stored: bool = False) -> None:
    if key not in data:
        _invalid(context, stored)
    _same(data[key], expected, context, stored)


def _invalid(context: str, stored: bool = False) -> None:
    if stored:
        raise Failure(Status.CORRUPT, "Stored flag is unavailable", f"checker - invalid {context}")
    raise Failure(Status.MUMBLE, "Invalid service response", f"checker - invalid {context}")


@dataclass(frozen=True)
class Identity:
    username: str
    password: str
    user_id: str
    session: Session


def _action(args: list[str] | None) -> None:
    try:
        arguments = Arguments.parse(sys.argv[1:] if args is None else args)
        client = Client(arguments.host)
        if arguments.action == "put":
            state = run_put(client, arguments.private, arguments.flag, arguments.place)
            print(state.object_id)
            print(state.encode(), file=sys.stderr)
        elif arguments.action == "get":
            run_get(client, arguments.private, arguments.flag, arguments.place)
            print("OK")
        else:
            run_check(client)
            print("OK")
    except Failure:
        raise
    except Exception as exc:
        raise Failure(
            Status.CHECK_FAILED, "Checker failed", f"checker - unexpected internal error ({type(exc).__name__})"
        ) from exc


def main(args: list[str] | None = None) -> int:
    try:
        _action(args)
    except Failure as failure:
        print(failure.public)
        print(failure.private, file=sys.stderr)
        return int(failure.status)
    return int(Status.UP)


if __name__ == "__main__":
    raise SystemExit(main())
