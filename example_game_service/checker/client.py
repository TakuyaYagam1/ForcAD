from __future__ import annotations

import base64
import http.client
import ipaddress
import json
import re
import socket
import time
from dataclasses import dataclass
from email import policy
from email.parser import Parser
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

import checklib

try:
    from .protocol import UUID_TEXT, Failure, Status
except ImportError:
    from protocol import UUID_TEXT, Failure, Status

DEFAULT_PORT = 8081
REQUEST_TIMEOUT = 1.5
ACTION_BUDGET = 16.0
MAX_REQUESTS = 48
MAX_REQUEST_BODY = 131072
MAX_ARCHIVE_BODY = 1048576
MAX_RESPONSE_BYTES = 65536
READ_CHUNK_BYTES = 4096
EVIDENCE_GRANT = re.compile(r"(?![ \t])[^\x00-\x08\x0a-\x1f\x7f\ud800-\udfff]{32,512}(?<![ \t])\Z")
_HOSTNAME = re.compile(
    r"(?=.{1,253}\Z)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)"
    r"(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*\.?\Z"
)
_HTTP_TOKEN = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+\Z")
_HTTP_PATH = re.compile(r"/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*\Z")
_COOKIE_VALUE = re.compile(r"[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}\Z")
_COOKIE_DATE = re.compile(
    r"(?:[A-Za-z]+, )?[0-9]{1,2}[ -][A-Za-z]{3}[ -](?:[0-9]{2}|[0-9]{4}) "
    r"[0-9]{2}:[0-9]{2}:[0-9]{2} (?:GMT|UTC|[+-][0-9]{4})",
    re.IGNORECASE | re.ASCII,
)
_BASE64URL = re.compile(r"[A-Za-z0-9_-]+\Z")


class EvidenceDenied(Failure):
    pass


def uuid_field(data: dict, key: str, stored: bool = False) -> str:
    value = data.get(key)
    if (
        type(value) is not str
        or not UUID_TEXT.fullmatch(value)
        or value == "00000000-0000-0000-0000-000000000000"
    ):
        Client._invalid_json("identifier", stored)
    return value.lower()


@dataclass
class Session:
    access_token: str
    refresh_token: str
    expires_in: int
    user_id: str
    username: str


class Client:
    def __init__(self, host: str):
        self.host, self.port = self.address(host)
        self.deadline = time.monotonic() + ACTION_BUDGET
        self.request_count = 0
        self.last_user_agent = ""

    def _next_user_agent(self) -> str:
        # checklib samples with replacement and its data can include blank lines.
        for _ in range(8):
            agent = checklib.rnd_useragent().strip()
            if agent and agent != self.last_user_agent and agent.isascii() and agent.isprintable():
                self.last_user_agent = agent
                return agent
        raise Failure(
            Status.CHECK_FAILED,
            "Checker failed",
            "Client._next_user_agent - no usable User-Agent from checklib",
        )

    @staticmethod
    def address(host: str) -> tuple[str, int]:
        try:
            if (
                type(host) is not str
                or not host
                or len(host) > 260
                or host != host.strip()
                or any(ord(char) <= 32 or ord(char) == 127 for char in host)
            ):
                raise ValueError("invalid host")
            if "%" in host or host.endswith(":") and host.count(":") == 1:
                raise ValueError("invalid host or port")
            if host.count(":") > 1 and not host.startswith("["):
                return str(ipaddress.IPv6Address(host)), DEFAULT_PORT
            parts = urlsplit(f"//{host}")
            if (
                not parts.hostname
                or parts.username is not None
                or parts.password is not None
                or parts.path
                or parts.query
                or parts.fragment
                or parts.port == 0
            ):
                raise ValueError("invalid host")
            if host.startswith("["):
                if not re.fullmatch(r"\[[^]]+\](?::[0-9]+)?", host):
                    raise ValueError("invalid IPv6 host")
                return str(ipaddress.IPv6Address(parts.hostname)), parts.port or DEFAULT_PORT
            if not _HOSTNAME.fullmatch(parts.hostname):
                raise ValueError("invalid hostname")
            return parts.hostname, parts.port or DEFAULT_PORT
        except (TypeError, ValueError):
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Client.address - expected a hostname or IP address with optional port",
            ) from None

    def remaining(self) -> float:
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise Failure(
                Status.DOWN,
                "Service unavailable",
                "Client.remaining - total action deadline exceeded",
            )
        return remaining

    def timeout(self) -> float:
        return min(REQUEST_TIMEOUT, self.remaining())

    def request_json(
        self,
        method: str,
        path: str,
        expected: int,
        payload: dict | None = None,
        session: Session | None = None,
        cookie: str | None = None,
        headers: dict[str, str] | None = None,
        stored: bool = False,
        content_type: str | None = None,
        raw_body: bytes | None = None,
        max_body_bytes: int = MAX_REQUEST_BODY,
    ) -> dict:
        data, response_headers = self._request_json(
            method,
            path,
            expected,
            payload,
            session,
            cookie,
            headers,
            stored,
            content_type,
            raw_body,
            max_body_bytes,
        )
        self.validate_no_cookie(response_headers)
        return data

    def _request_json(
        self,
        method: str,
        path: str,
        expected: int,
        payload: dict | None = None,
        session: Session | None = None,
        cookie: str | None = None,
        headers: dict[str, str] | None = None,
        stored: bool = False,
        content_type: str | None = None,
        raw_body: bytes | None = None,
        max_body_bytes: int = MAX_REQUEST_BODY,
    ) -> tuple[dict, object]:
        body, request_headers = self._prepare_request(
            method,
            path,
            expected,
            payload,
            session.access_token if session is not None else None,
            cookie,
            headers,
            content_type,
            raw_body,
            max_body_bytes,
        )
        renewals = 0
        while True:
            status, response_headers, content = self._exchange(
                method, path, body, request_headers, expected, stored
            )
            self.validate_content_type(response_headers)
            data = self.parse_json(content)
            if status in {401, 403}:
                self.validate_no_cookie(response_headers)
                self._validate_error(data)
                if status == 401 and session is not None and expected != 401 and renewals < 2:
                    self.refresh(session, stored=stored)
                    request_headers["Authorization"] = f"Bearer {session.access_token}"
                    renewals += 1
                    continue
                self.validate_status(status, expected, stored, EvidenceDenied if status == 403 else Failure)
            return data, response_headers

    def _exchange(
        self,
        method: str,
        path: str,
        body: bytes | None,
        request_headers: dict[str, str | bytes],
        expected: int,
        stored: bool,
    ) -> tuple[int, object, bytes]:
        if self.request_count >= MAX_REQUESTS:
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Client._exchange - request count limit exceeded",
            )
        request_headers["User-Agent"] = self._next_user_agent()
        connection = http.client.HTTPConnection(self.host, self.port, timeout=self.timeout())
        self.request_count += 1
        try:
            connection.connect()
            transport = connection.sock
            if transport is None:
                raise http.client.HTTPException("missing connection socket")
            transport.settimeout(self.timeout())
            connection.request(method, path, body=body, headers=request_headers)
            transport.settimeout(self.timeout())
            response = connection.getresponse()
            response_headers = response.headers
            if not (
                (response.status == 401 and "Authorization" in request_headers)
                or (response.status == 403 and "X-Evidence-Grant" in request_headers)
            ):
                self.validate_status(response.status, expected, stored)
            self.validate_framing(response_headers)
            content = self.read_body(response, transport, response_headers)
            return response.status, response_headers, content
        except Failure:
            raise
        except TimeoutError:
            raise Failure(
                Status.DOWN,
                "Service unavailable",
                "Client._exchange - transport timeout",
            ) from None
        except OSError as exc:
            raise Failure(
                Status.DOWN,
                "Service unavailable",
                f"Client._exchange - transport failure ({type(exc).__name__})",
            ) from None
        except http.client.HTTPException as exc:
            raise Failure(
                Status.MUMBLE,
                "Invalid service response",
                f"Client._exchange - invalid HTTP response ({type(exc).__name__})",
            ) from None
        finally:
            connection.close()

    @staticmethod
    def _prepare_request(
        method: str,
        path: str,
        expected: int,
        payload: dict | None,
        bearer: str | None,
        cookie: str | None,
        headers: dict[str, str] | None,
        content_type: str | None,
        raw_body: bytes | None,
        max_body_bytes: int,
    ) -> tuple[bytes | None, dict[str, str | bytes]]:
        if (
            type(method) is not str
            or not _HTTP_TOKEN.fullmatch(method)
            or type(path) is not str
            or not _HTTP_PATH.fullmatch(path)
            or path.startswith("//")
            or "#" in path
            or type(expected) is not int
            or not 100 <= expected <= 599
            or type(max_body_bytes) is not int
            or not 0 <= max_body_bytes <= MAX_ARCHIVE_BODY
            or (payload is not None and raw_body is not None)
        ):
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Client._prepare_request - invalid request parameters",
            )
        try:
            if payload is not None:
                if type(payload) is not dict:
                    raise ValueError("payload must be an object")
                body = json.dumps(
                    payload,
                    separators=(",", ":"),
                    ensure_ascii=False,
                    allow_nan=False,
                ).encode("utf-8")
                request_content_type = "application/json"
            else:
                if raw_body is not None and type(raw_body) is not bytes:
                    raise ValueError("raw body must be bytes")
                body = raw_body
                request_content_type = content_type
        except (TypeError, ValueError, UnicodeError, RecursionError):
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Client._prepare_request - payload is not valid JSON",
            ) from None
        if body is not None and len(body) > max_body_bytes:
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Client._prepare_request - request body exceeds size limit",
            )
        request_headers: dict[str, str | bytes] = {"Accept": "application/json", "Connection": "close"}
        if headers is not None:
            if type(headers) is not dict:
                raise Failure(
                    Status.CHECK_FAILED,
                    "Checker invocation failed",
                    "Client._prepare_request - headers must be a mapping",
                )
            reserved = {"accept", "connection", "authorization", "cookie", "content-length", "user-agent"}
            for name, value in headers.items():
                if (
                    type(name) is not str
                    or not _HTTP_TOKEN.fullmatch(name)
                    or type(value) is not str
                    or "\r" in value
                    or "\n" in value
                    or name.lower() in reserved
                    or (name.lower() == "x-evidence-grant" and not EVIDENCE_GRANT.fullmatch(value))
                ):
                    raise Failure(
                        Status.CHECK_FAILED,
                        "Checker invocation failed",
                        "Client._prepare_request - invalid request header",
                    )
                request_headers[name] = value.encode("utf-8") if name.lower() == "x-evidence-grant" else value
        if request_content_type is not None:
            if (
                type(request_content_type) is not str
                or "\r" in request_content_type
                or "\n" in request_content_type
                or not request_content_type
            ):
                raise Failure(
                    Status.CHECK_FAILED,
                    "Checker invocation failed",
                    "Client._prepare_request - invalid content type",
                )
            request_headers["Content-Type"] = request_content_type
        if cookie is not None:
            if not Client._valid_refresh_token(cookie):
                raise Failure(
                    Status.CHECK_FAILED,
                    "Checker invocation failed",
                    "Client._prepare_request - invalid refresh token",
                )
            request_headers["Cookie"] = f"refresh_token={cookie}"
        if bearer is not None:
            try:
                Client._access_token_claims(bearer)
            except ValueError:
                raise Failure(
                    Status.CHECK_FAILED,
                    "Checker invocation failed",
                    "Client._prepare_request - invalid bearer token",
                ) from None
            request_headers["Authorization"] = f"Bearer {bearer}"
        return body, request_headers

    def validate_status(self, status: int, expected: int, stored: bool, failure: type[Failure] = Failure) -> None:
        if status == expected:
            return
        if stored and status in {401, 403, 404, 410}:
            raise failure(
                Status.CORRUPT,
                "Stored flag is unavailable",
                f"Client.validate_status - stored object is inaccessible (HTTP {status})",
            )
        verdict = Status.DOWN if status == 429 or 500 <= status <= 599 else Status.MUMBLE
        raise failure(
            verdict,
            "Unexpected service response",
            f"Client.validate_status - expected HTTP {expected}, received {status}",
        )

    def validate_framing(self, headers: object) -> None:
        content_length = headers.get_all("Content-Length", [])
        transfer_encoding = headers.get_all("Transfer-Encoding", [])
        if len(content_length) > 1:
            self._invalid_http("duplicate content length")
        if content_length:
            value = content_length[0]
            if not value.isascii() or not value.isdecimal() or len(value) > 10:
                self._invalid_http("invalid content length")
            if int(value) > MAX_RESPONSE_BYTES:
                self._invalid_http("response length exceeds limit")
        if content_length and transfer_encoding:
            self._invalid_http("conflicting response framing")
        if transfer_encoding and (
            len(transfer_encoding) != 1 or transfer_encoding[0].lower() != "chunked"
        ):
            self._invalid_http("invalid transfer encoding")
        if headers.get_all("Content-Encoding", []) not in ([], ["identity"]):
            self._invalid_http("unexpected content encoding")

    def read_body(self, response: http.client.HTTPResponse, transport: socket.socket, headers: object) -> bytes:
        expected_length = headers.get_all("Content-Length", [])
        declared = int(expected_length[0]) if expected_length else None
        content = bytearray()
        while len(content) <= MAX_RESPONSE_BYTES and not response.isclosed():
            transport.settimeout(self.timeout())
            chunk = response.read1(min(READ_CHUNK_BYTES, MAX_RESPONSE_BYTES + 1 - len(content)))
            if not chunk:
                break
            content.extend(chunk)
        if len(content) > MAX_RESPONSE_BYTES:
            self._invalid_http("response exceeds size limit")
        if declared is not None and len(content) != declared:
            self._invalid_http("truncated response body")
        return bytes(content)

    def validate_content_type(self, headers: object) -> None:
        values = headers.get_all("Content-Type", [])
        if len(values) != 1 or "\r" in values[0] or "\n" in values[0]:
            self._invalid_http("expected one JSON content type")
        try:
            parsed = Parser(policy=policy.default).parsestr(f"Content-Type: {values[0]}\n\n")
            content_type = parsed.get_content_type()
            charset = parsed.get_content_charset()
            params = parsed.get_params(header="content-type", failobj=[])
            defects = parsed.defects
        except (TypeError, ValueError):
            content_type = ""
            charset = ""
            params = []
            defects = (True,)
        if (
            defects
            or content_type != "application/json"
            or (charset is not None and charset.lower() != "utf-8")
            or len(params) > 2
            or not params
            or params[0][0].lower() != "application/json"
            or (
                len(params) == 2
                and (
                    params[1][0].lower() != "charset"
                    or str(params[1][1]).lower() != "utf-8"
                )
            )
        ):
            self._invalid_http("expected application/json UTF-8")

    def validate_session_headers(self, headers: object) -> str:
        cache = headers.get_all("Cache-Control", [])
        if len(cache) != 1 or cache[0].strip(" \t").lower() != "no-store":
            self._invalid_http("session response must be no-store")
        if headers.get_all("Set-Cookie2", []):
            self._invalid_http("unexpected legacy cookie")
        values = headers.get_all("Set-Cookie", [])
        if len(values) != 1:
            self._invalid_http("expected one refresh cookie")
        parts = values[0].split(";")
        name, sep, token = parts[0].strip(" \t").partition("=")
        if name != "refresh_token" or not sep:
            self._invalid_http("expected refresh_token cookie")
        if len(token) >= 2 and token[0] == token[-1] == '"':
            token = token[1:-1]
        if not self._valid_refresh_token(token):
            self._invalid_http("invalid refresh cookie")
        attributes = {}
        for part in parts[1:]:
            name, sep, value = part.strip(" \t").partition("=")
            name = name.lower()
            if name in attributes:
                self._invalid_http("duplicate refresh cookie attribute")
            if name in {"secure", "httponly"}:
                if sep:
                    self._invalid_http("invalid refresh cookie flag")
            elif name == "priority":
                if value.lower() not in {"low", "medium", "high"}:
                    self._invalid_http("invalid refresh cookie priority")
            elif name not in {"path", "samesite", "max-age", "expires"} or not value:
                self._invalid_http("invalid refresh cookie attribute")
            attributes[name] = value
        if (
            attributes.get("path") != "/api/v1/auth"
            or "httponly" not in attributes
            or attributes.get("samesite", "").lower() != "strict"
        ):
            self._invalid_http("invalid refresh cookie attributes")
        if "max-age" in attributes:
            age = attributes["max-age"]
            if not age.isascii() or not age.isdecimal() or not age.strip("0"):
                self._invalid_http("invalid refresh cookie lifetime")
        if "expires" in attributes:
            if not _COOKIE_DATE.fullmatch(attributes["expires"]):
                self._invalid_http("invalid refresh cookie expiry")
            try:
                expiry = parsedate_to_datetime(attributes["expires"])
                if expiry.tzinfo is None:
                    self._invalid_http("invalid refresh cookie expiry")
            except (OverflowError, OSError, TypeError, ValueError):
                self._invalid_http("invalid refresh cookie expiry")
        return token

    def validate_no_cookie(self, headers: object) -> None:
        if headers.get_all("Set-Cookie", []) or headers.get_all("Set-Cookie2", []):
            self._invalid_http("unexpected cookie in response")

    @staticmethod
    def parse_json(content: bytes) -> dict:
        try:
            data = json.loads(
                content.decode("utf-8"),
                object_pairs_hook=Client._unique_object,
                parse_constant=Client._reject_constant,
            )
        except (UnicodeError, ValueError, TypeError, RecursionError):
            raise Failure(
                Status.MUMBLE,
                "Invalid service response",
                "Client.parse_json - expected bounded UTF-8 JSON",
            ) from None
        if type(data) is not dict:
            raise Failure(
                Status.MUMBLE,
                "Invalid service response",
                "Client.parse_json - expected a JSON object",
            )
        return data

    @staticmethod
    def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate JSON field")
            result[key] = value
        return result

    @staticmethod
    def _reject_constant(value: str) -> None:
        raise ValueError("invalid JSON constant")

    @staticmethod
    def _access_token_claims(value: str) -> dict:
        if type(value) is not str or not 1 <= len(value) <= 4096:
            raise ValueError("invalid access token")
        parts = value.split(".")
        if len(parts) != 3:
            raise ValueError("invalid JWT")
        header = Client._decode_json_object(Client._decode_base64url(parts[0]))
        alg = header.get("alg")
        if (
            not isinstance(alg, str)
            or not re.fullmatch(r"[!-~]+", alg)
            or alg.lower() == "none"
            or header.get("b64", True) is not True
        ):
            raise ValueError("invalid JWT header")
        Client._decode_base64url(parts[2])
        return Client._decode_json_object(Client._decode_base64url(parts[1]))

    @staticmethod
    def validate_access_token(value: str, expires_in: int | None = None) -> None:
        claims = Client._access_token_claims(value)
        for name in ("iat", "nbf", "exp"):
            if name in claims and (
                type(claims[name]) not in (int, float) or not 0 <= claims[name] < 253402300800
            ):
                raise ValueError("invalid JWT time")
        expires = claims.get("exp")
        if expires is None:
            return
        not_before = claims.get("nbf")
        if not_before is not None and not_before >= expires:
            raise ValueError("invalid JWT validity interval")
        issued = claims.get("iat")
        if issued is not None:
            lifetime = expires - issued
            if not 0 < lifetime <= 300 or (expires_in is not None and abs(lifetime - expires_in) > 5):
                raise ValueError("invalid JWT lifetime")

    @staticmethod
    def _decode_json_object(raw: bytes) -> dict:
        try:
            value = json.loads(
                raw.decode("utf-8"),
                object_pairs_hook=Client._unique_object,
                parse_constant=Client._reject_constant,
            )
        except (UnicodeError, ValueError, TypeError, RecursionError) as exc:
            raise ValueError("invalid JWT JSON") from exc
        if type(value) is not dict:
            raise ValueError("JWT part must be an object")
        return value

    @staticmethod
    def _decode_base64url(value: str) -> bytes:
        if type(value) is not str or not _BASE64URL.fullmatch(value):
            raise ValueError("invalid base64url")
        try:
            raw = base64.b64decode(value + "=" * ((4 - len(value) % 4) % 4), altchars=b"-_", validate=True)
        except (ValueError, base64.binascii.Error) as exc:
            raise ValueError("invalid base64url") from exc
        if Client._encode_base64url(raw) != value:
            raise ValueError("non-canonical base64url")
        return raw

    @staticmethod
    def _encode_base64url(value: bytes) -> str:
        return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")

    @staticmethod
    def _valid_refresh_token(value: object) -> bool:
        if type(value) is not str or not _COOKIE_VALUE.fullmatch(value):
            return False
        if value.count(".") in (2, 4):
            try:
                header = Client._decode_json_object(Client._decode_base64url(value.partition(".")[0]))
            except ValueError:
                return True
            if "alg" in header:
                return False
        return True

    def register(self, username: str, password: str) -> str:
        data = self.request_json(
            "POST",
            "/api/v1/auth/register",
            201,
            {"username": username, "password": password},
        )
        self._expect_fields(data, {"id", "username"})
        user_id = uuid_field(data, "id")
        if self._text(data, "username") != username:
            self._invalid_json("registration user")
        return user_id

    def login(self, username: str, password: str, stored: bool = False) -> Session:
        data, headers = self._request_json(
            "POST",
            "/api/v1/auth/login",
            200,
            {"username": username, "password": password},
            stored=stored,
        )
        return self._session(data, headers, username)

    def refresh(self, session: Session, stored: bool = False) -> None:
        data, headers = self._request_json(
            "POST",
            "/api/v1/auth/refresh",
            200,
            cookie=session.refresh_token,
            stored=stored,
        )
        updated = self._session(data, headers, session.username)
        if updated.user_id != session.user_id:
            self._invalid_json("refresh user", stored)
        if updated.refresh_token == session.refresh_token:
            self._invalid_json("refresh rotation")
        session.access_token = updated.access_token
        session.refresh_token = updated.refresh_token
        session.expires_in = updated.expires_in

    def _session(self, data: dict, headers: object, username: str) -> Session:
        refresh_token = self.validate_session_headers(headers)
        self._expect_fields(data, {"access_token", "token_type", "expires_in", "user"})
        if data["token_type"] != "Bearer":
            self._invalid_json("session token type")
        expires_in = data["expires_in"]
        if type(expires_in) is not int or not 1 <= expires_in <= 300:
            self._invalid_json("session expiration")
        user = data["user"]
        if type(user) is not dict:
            self._invalid_json("session user")
        self._expect_fields(user, {"id", "username"})
        user_id = uuid_field(user, "id")
        if self._text(user, "username") != username:
            self._invalid_json("session username")
        access_token = self._text(data, "access_token")
        try:
            self.validate_access_token(access_token, expires_in)
        except ValueError:
            self._invalid_json("access token")
        return Session(access_token, refresh_token, expires_in, user_id, username)

    @staticmethod
    def _validate_error(data: dict) -> None:
        Client._expect_fields(data, {"code", "message", "request_id"}, {"fields"})
        Client._text(data, "code", maximum=64)
        Client._text(data, "message", maximum=256)
        Client._text(data, "request_id", maximum=64)
        fields = data.get("fields", {})
        if type(fields) is not dict:
            Client._invalid_json("error fields")
        for messages in fields.values():
            if type(messages) is not list or len(messages) > 4:
                Client._invalid_json("error fields")
            if any(type(message) is not str or len(message) > 256 for message in messages):
                Client._invalid_json("error fields")

    @staticmethod
    def _expect_fields(data: dict, required: set[str], optional: set[str] | None = None) -> None:
        allowed = required | (optional or set())
        if type(data) is not dict or not required.issubset(data) or not set(data).issubset(allowed):
            Client._invalid_json("response fields")

    @staticmethod
    def _text(data: dict, key: str, stored: bool = False, maximum: int = 4096) -> str:
        value = data.get(key)
        if (
            type(value) is not str
            or not value
            or len(value) > maximum
            or any(0xD800 <= ord(char) <= 0xDFFF for char in value)
        ):
            Client._invalid_json("text value", stored)
        return value

    @staticmethod
    def _invalid_json(context: str, stored: bool = False) -> None:
        if stored:
            raise Failure(
                Status.CORRUPT,
                "Stored flag is unavailable",
                f"Client - invalid stored {context}",
            )
        raise Failure(
            Status.MUMBLE,
            "Invalid service response",
            f"Client - invalid {context}",
        )

    @staticmethod
    def _invalid_http(context: str) -> None:
        raise Failure(
            Status.MUMBLE,
            "Invalid service response",
            f"Client - {context}",
        )
