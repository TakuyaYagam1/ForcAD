import json
import re
import uuid
from dataclasses import dataclass
from enum import IntEnum

FLAG = re.compile(r"[A-Z0-9]{31}=\Z")
PRIVATE_ID = re.compile(r"[0-9a-f]{40}\Z")
UUID_TEXT = re.compile(
    r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-"
    r"[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\Z"
)
USERNAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{2,63}\Z")
TIMESTAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?:\.[0-9]{1,9})?(?:Z|[+-][0-9]{2}:[0-9]{2})\Z"
)
STATE_VERSION = 1
MAX_STATE_BYTES = 4096
PLACE_FIELDS = {1: "credential_id", 2: "portfolio_id"}
PLACE_ARGS = frozenset(str(place) for place in PLACE_FIELDS)


class Status(IntEnum):
    UP = 101
    CORRUPT = 102
    MUMBLE = 103
    DOWN = 104
    CHECK_FAILED = 110


class Failure(Exception):
    def __init__(self, status: Status, public: str, private: str):
        super().__init__(private)
        self.status = status
        self.public = public
        self.private = private


@dataclass(frozen=True)
class Arguments:
    action: str
    host: str
    private: str = ""
    flag: str = ""
    place: int = 1

    @classmethod
    def parse(cls, args: list[str]) -> "Arguments":
        if len(args) == 2 and args[0] == "check" and args[1]:
            return cls("check", args[1])
        if len(args) != 5 or args[0] not in {"put", "get"} or not args[1]:
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Arguments.parse - expected check HOST or put/get HOST PRIVATE FLAG PLACE",
            )
        action, host, private, flag, raw_place = args
        if raw_place not in PLACE_ARGS or not FLAG.fullmatch(flag):
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Arguments.parse - invalid flag format or unsupported place",
            )
        if action == "put" and not PRIVATE_ID.fullmatch(private):
            raise Failure(
                Status.CHECK_FAILED,
                "Checker invocation failed",
                "Arguments.parse - PUT private ID must contain 40 lowercase hex characters",
            )
        return cls(action, host, private, flag, int(raw_place))


@dataclass(frozen=True)
class State:
    place: int
    username: str
    password: str
    object_id: str

    def encode(self) -> str:
        try:
            data = {
                "version": STATE_VERSION,
                "place": self.place,
                "username": self.username,
                "password": self.password,
                _object_field(self.place): self.object_id,
            }
            _validate_state(data, self.place)
            raw = json.dumps(data, separators=(",", ":"), ensure_ascii=True)
            if len(raw.encode("utf-8")) > MAX_STATE_BYTES:
                raise ValueError("state too large")
        except (TypeError, ValueError, UnicodeError, RecursionError) as exc:
            raise Failure(
                Status.CHECK_FAILED,
                "Checker state is invalid",
                "State.encode - invalid or oversized retrieval data",
            ) from exc
        return raw

    @classmethod
    def decode(cls, raw: str, place: int) -> "State":
        try:
            if type(raw) is not str or len(raw) > MAX_STATE_BYTES:
                raise ValueError("invalid state size")
            if len(raw.encode("utf-8")) > MAX_STATE_BYTES:
                raise ValueError("state too large")
            data = json.loads(
                raw,
                object_pairs_hook=_unique_object,
                parse_constant=_reject_constant,
            )
            if type(data) is not dict:
                raise ValueError("state must be an object")
            _validate_state(data, place)
        except (TypeError, ValueError, UnicodeError, RecursionError) as exc:
            raise Failure(
                Status.CHECK_FAILED,
                "Checker state is invalid",
                "State.decode - invalid retrieval data or place mismatch",
            ) from exc
        return cls(place, data["username"], data["password"], data[PLACE_FIELDS[place]])


def _object_field(place: int) -> str:
    if type(place) is not int or place not in PLACE_FIELDS:
        raise ValueError("invalid place")
    return PLACE_FIELDS[place]


def _validate_state(data: dict, requested_place: int) -> None:
    if type(data) is not dict:
        raise ValueError("state must be an object")
    field = _object_field(requested_place)
    if set(data) != {"version", "place", "username", "password", field}:
        raise ValueError("invalid state fields")
    if type(data["version"]) is not int or data["version"] != STATE_VERSION:
        raise ValueError("unsupported state version")
    if type(data["place"]) is not int or data["place"] != requested_place:
        raise ValueError("place mismatch")
    username = data["username"]
    if type(username) is not str or not USERNAME.fullmatch(username):
        raise ValueError("invalid username")
    password = data["password"]
    if (
        type(password) is not str
        or not 12 <= len(password) <= 128
        or len(password.encode("utf-8")) > 128
        or any(ord(char) < 32 or ord(char) == 127 for char in password)
    ):
        raise ValueError("invalid password")
    if not _valid_uuid(data[field]):
        raise ValueError(f"invalid {field}")


def _valid_uuid(value: object) -> bool:
    if type(value) is not str or not UUID_TEXT.fullmatch(value):
        return False
    try:
        return uuid.UUID(value).int != 0
    except ValueError:
        return False


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate state field")
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ValueError(f"invalid JSON constant: {value}")
