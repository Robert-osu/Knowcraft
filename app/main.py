from contextlib import asynccontextmanager
from datetime import date, datetime, time, timedelta, timezone
import math
import os
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import json
import logging
from pathlib import Path
import uuid
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field, field_validator

from .database import get_db
from .dialogue_scheduler import router as dialogue_router, run_thought_scheduler
from .application_modules import DialogueSchedulerModule, GameplayRuntimeModule
from .module_system import ApplicationModuleHost
from .flashcards import router as flashcards_router
from .knowledge_graph import router as knowledge_graph_router
from .knowledge_graph_curation import router as knowledge_graph_curation_router
from .assistant_library import router as assistant_library_router
from .assistant_activity import router as assistant_activity_router
from .models import DailyLearningReport, DailyReportScheduleState, FlashcardReview, GameAchievementCounter, GameAchievementReward, GameAchievementUnlock, GameActorSkillProgress, GameCharacterProgress, SkillProgress, Topic, TopicProgressEvent
from .schemas import TopicOut, TopicUpdate
from .startup import initialize_database
from .storage import ANKI_MEDIA_DIR, SUBJECTS_DIR
from .identity.router import router as identity_router
from .network_gateway.router import router as network_gateway_router

BASE_DIR = Path(__file__).resolve().parent
ANKI_MEDIA_DIR.mkdir(parents=True, exist_ok=True)


_GAMEPLAY_RUNTIME_REQUIRED_ENV = (
    "KNOWCRAFT_SERVER_ID",
    "KNOWCRAFT_WORLD_ID",
    "KNOWCRAFT_GAMEPLAY_DATABASE_URL",
    "KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL",
)
_GAMEPLAY_RUNTIME_SIGNAL_ENV = (
    "KNOWCRAFT_CONTROL_PLANE",
    "KNOWCRAFT_ETCD_ENDPOINT",
    *_GAMEPLAY_RUNTIME_REQUIRED_ENV,
)


def _gameplay_runtime_requested() -> bool:
    return any(os.getenv(name, "").strip() for name in _GAMEPLAY_RUNTIME_SIGNAL_ENV)


def _build_gameplay_runtime():
    """Build the PostgreSQL Region host with an explicitly selected Control Plane."""
    configured = {
        name: os.getenv(name, "").strip() for name in _GAMEPLAY_RUNTIME_REQUIRED_ENV
    }
    missing = [name for name, value in configured.items() if not value]
    if missing:
        raise RuntimeError(
            "Incomplete gameplay runtime configuration; missing: " + ", ".join(missing)
        )
    provider = os.getenv("KNOWCRAFT_CONTROL_PLANE", "").strip().lower()
    if provider not in {"local", "etcd"}:
        raise RuntimeError(
            "Set KNOWCRAFT_CONTROL_PLANE explicitly to 'local' or 'etcd'; "
            "automatic Control Plane fallback is disabled"
        )

    from .game_runtime import (
        PostgresAuthoritativeCommitter,
        ServerMultiRegionRuntime,
    )
    from .game_runtime.region_modules import build_region_modules
    from .game_runtime.gameplay_database import get_gameplay_engine

    server_id = configured["KNOWCRAFT_SERVER_ID"]
    world_id = configured["KNOWCRAFT_WORLD_ID"]
    coordinator_id = os.getenv("KNOWCRAFT_COORDINATOR_SERVER_ID", "").strip() or server_id
    if coordinator_id != server_id:
        raise RuntimeError(
            "Remote Coordinator is disabled until an authenticated Coordinator "
            "capability exchange is implemented; set KNOWCRAFT_COORDINATOR_SERVER_ID "
            "to KNOWCRAFT_SERVER_ID"
        )

    lease_ttl = int(os.getenv("KNOWCRAFT_OWNERSHIP_LEASE_TTL", "15"))
    if provider == "local":
        from .game_runtime import PostgresLocalControlPlaneClient
        control_plane = PostgresLocalControlPlaneClient(
            server_id=server_id,
            lease_ttl_seconds=lease_ttl,
        )
    else:
        endpoint = os.getenv("KNOWCRAFT_ETCD_ENDPOINT", "").strip()
        if not endpoint:
            raise RuntimeError(
                "KNOWCRAFT_CONTROL_PLANE='etcd' requires KNOWCRAFT_ETCD_ENDPOINT"
            )
        from .game_runtime import EtcdV3ControlPlaneClient
        control_plane = EtcdV3ControlPlaneClient(
            endpoint=endpoint,
            server_id=server_id,
            bearer_token=os.getenv("KNOWCRAFT_ETCD_TOKEN", "").strip() or None,
            ca_file=os.getenv("KNOWCRAFT_ETCD_CA_FILE", "").strip() or None,
            lease_ttl_seconds=lease_ttl,
            request_timeout_seconds=float(os.getenv("KNOWCRAFT_ETCD_REQUEST_TIMEOUT", "2")),
            lease_safety_margin_seconds=float(os.getenv("KNOWCRAFT_OWNERSHIP_SAFETY_MARGIN", "3")),
        )
    # Force URL/driver validation during startup, before any Region is admitted.
    gameplay_engine = get_gameplay_engine()

    # Published multiplayer World loading is opt-in until World Creation
    # migrations 0015–0016, actor/transfer migrations 0018–0021, local Control Plane migration 0022 when selected, and the runtime
    # role's required SELECT/EXECUTE grants exist on the target PostgreSQL DB.
    published_version = os.getenv("KNOWCRAFT_PUBLISHED_WORLD_VERSION", "").strip()
    published_snapshot = None
    published_snapshot_projection = None
    player_spawn_region_id = None
    region_modules = build_region_modules()
    if published_version:
        from .world_creation import (
            PostgresWorldRepository,
            build_published_terrain_modules,
            project_published_world_snapshot,
        )
        published_snapshot = PostgresWorldRepository(
            gameplay_engine
        ).load_published(world_id, published_version)
        published_snapshot_projection = project_published_world_snapshot(published_snapshot)
        published_modules = build_published_terrain_modules(published_snapshot)
        region_modules = (*region_modules, *published_modules)
        if any(
            layer.layer_id == "knowcraft.objects.starting-base"
            and layer.layer_kind == "object"
            for layer in published_snapshot.layer_artifacts
        ):
            from .world_creation.spawn import resolve_headquarters_spawn_point_from_verified_snapshot
            player_spawn_region_id = resolve_headquarters_spawn_point_from_verified_snapshot(
                published_snapshot,
            ).region_id

    runtime = ServerMultiRegionRuntime(
        world_id,
        local_server_id=server_id,
        coordinator_server_id=coordinator_id,
        postgres_committer=PostgresAuthoritativeCommitter(),
        consensus_control_plane=control_plane,
        region_modules=region_modules,
        player_spawn_region_id=player_spawn_region_id,
        published_world_definition_version=(
            None if published_snapshot is None else published_snapshot.definition.version
        ),
        ownership_renew_interval_seconds=float(
            os.getenv("KNOWCRAFT_OWNERSHIP_RENEW_INTERVAL", "5")
        ),
    )
    for placement in runtime.control_plane.placements():
        if (
            placement.owner_server_id == server_id
            and placement.coordinator_server_id != coordinator_id
        ):
            raise RuntimeError(
                f"Persisted Region {placement.region_id!r} uses Coordinator "
                f"{placement.coordinator_server_id!r}, not configured {coordinator_id!r}"
            )

    regions_json = os.getenv("KNOWCRAFT_REGIONS_JSON", "").strip()
    if published_snapshot is not None:
        if regions_json:
            raise RuntimeError(
                "KNOWCRAFT_PUBLISHED_WORLD_VERSION and KNOWCRAFT_REGIONS_JSON "
                "are mutually exclusive; the published World owns the Region layout"
            )
        from .world_creation import register_published_regions
        register_published_regions(runtime, published_snapshot)
    elif regions_json:
        try:
            definitions = json.loads(regions_json)
        except json.JSONDecodeError as exc:
            raise RuntimeError("KNOWCRAFT_REGIONS_JSON must contain a JSON array") from exc
        if not isinstance(definitions, list):
            raise RuntimeError("KNOWCRAFT_REGIONS_JSON must contain a JSON array")
        for item in definitions:
            if not isinstance(item, dict):
                raise RuntimeError("each configured Region must be a JSON object")
            region_id = item.get("region_id")
            chunks = item.get("chunks")
            if not isinstance(chunks, list):
                raise RuntimeError(f"Region {region_id!r} must define chunks as [[x, y], ...]")
            normalized_chunks = []
            for coordinate in chunks:
                if (
                    not isinstance(coordinate, list)
                    or len(coordinate) != 2
                    or any(isinstance(value, bool) or not isinstance(value, int) for value in coordinate)
                ):
                    raise RuntimeError(
                        f"Region {region_id!r} contains an invalid chunk coordinate"
                    )
                normalized_chunks.append(tuple(coordinate))
            runtime.register_region(region_id, normalized_chunks)

    if runtime.diagnostics()["region_count"] == 0:
        raise RuntimeError(
            "No local Regions are configured; define KNOWCRAFT_REGIONS_JSON "
            "or persist Region placement before enabling distributed gameplay"
        )
    # Cache the verified, detached immutable projection once at startup; Gateway only streams it.
    runtime.published_world_snapshot = published_snapshot_projection
    return runtime


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Compose lifecycle-managed subsystems; keep domain wiring out of the host."""
    initialize_database()
    app.state.game_runtime = None
    module_host = ApplicationModuleHost()
    module_host.add(DialogueSchedulerModule(run_thought_scheduler))
    if _gameplay_runtime_requested():
        module_host.add(GameplayRuntimeModule(_build_gameplay_runtime))
    app.state.module_host = module_host
    try:
        await module_host.start()
        runtime = module_host.context.get("game.runtime")
        app.state.game_runtime = runtime
        if runtime is not None:
            logging.getLogger(__name__).info(
                "Distributed gameplay runtime started: %s", runtime.diagnostics()
            )
        yield
    finally:
        try:
            await module_host.stop()
        except Exception:
            logging.getLogger(__name__).exception(
                "Application module host failed to stop cleanly: %s",
                module_host.diagnostics(),
            )
        finally:
            app.state.game_runtime = None
            app.state.module_host = None

app = FastAPI(
    title="DevRoadmap API",
    version="0.2.0",
    description="Персональный backend roadmap с практикой на Mine3d",
    lifespan=lifespan,
)


class GameAssetsStaticFiles(StaticFiles):
    """Serve game assets while keeping standalone website pages disabled."""

    async def get_response(self, path: str, scope):
        # The game is served by the root route; no other HTML page is a public entry point.
        if path.lower().endswith((".html", ".htm")) and path.lower() != "game.html":
            raise HTTPException(status_code=404, detail="Page not found")
        return await super().get_response(path, scope)


app.mount("/static", GameAssetsStaticFiles(directory=BASE_DIR / "static"), name="static")
app.mount("/anki-media", StaticFiles(directory=ANKI_MEDIA_DIR), name="anki-media")
app.include_router(flashcards_router)
app.include_router(knowledge_graph_router)
app.include_router(knowledge_graph_curation_router)
app.include_router(assistant_library_router)
app.include_router(assistant_activity_router)
app.include_router(dialogue_router)
app.include_router(identity_router)
app.include_router(network_gateway_router)


@app.middleware("http")
async def request_diagnostics(request, call_next):
    """Attach a stable request ID and log unexpected endpoint failures with traceback."""
    request_id = request.headers.get("X-Request-ID", "").strip()
    if not request_id or len(request_id) > 100 or any(ord(char) < 33 or ord(char) > 126 for char in request_id):
        request_id = str(uuid.uuid4())
    request.state.request_id = request_id
    try:
        response = await call_next(request)
    except Exception:
        logger.exception(
            "Unhandled request failure request_id=%s method=%s path=%s",
            request_id, request.method, request.url.path,
        )
        response = Response(
            content=json.dumps({
                "detail": "Внутренняя ошибка сервера. Передай request_id для диагностики.",
                "code": "internal_server_error",
                "request_id": request_id,
            }, ensure_ascii=False),
            status_code=500,
            media_type="application/json",
        )
    response.headers["X-Request-ID"] = request_id
    if request.url.path.startswith("/api/identity/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
    return response


class SkillProgressUpdate(BaseModel):
    level: int = Field(ge=1)
    current_xp: int = Field(ge=0)


class GameAchievementEvent(BaseModel):
    event: str = Field(min_length=1, max_length=120)
    amount: int = Field(default=1, ge=1, le=10000)


class SubjectCreate(BaseModel):
    title: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=300)

    @field_validator("title")
    @classmethod
    def clean_title(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 2:
            raise ValueError("Название должно содержать минимум 2 символа")
        return value

    @field_validator("description")
    @classmethod
    def clean_description(cls, value: str) -> str:
        return value.strip()


@app.get("/game", include_in_schema=False)
def standalone_game():
    return FileResponse(BASE_DIR / "static" / "game.html")


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(BASE_DIR / "static" / "game.html")


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "devroadmap"}


class SpeechSynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4500)


@app.post("/api/tts/synthesize")
def synthesize_speech(payload: SpeechSynthesisRequest):
    """Forward synthesis to the authenticated local Baya service."""
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Текст для озвучивания пуст.")
    if len(text.encode("utf-8")) > 4500:
        raise HTTPException(status_code=413, detail="Текст слишком длинный для одного запроса озвучивания.")

    service_url = os.getenv("LOCAL_TTS_URL", "").strip()
    service_token = os.getenv("LOCAL_TTS_TOKEN", "").strip()
    if not service_url or not service_token:
        raise HTTPException(
            status_code=503,
            detail="Локальный TTS-сервис не настроен: проверь LOCAL_TTS_URL и LOCAL_TTS_TOKEN.",
        )

    request_body = json.dumps({"text": text}, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        service_url.rstrip("/") + "/synthesize",
        data=request_body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Authorization": "Bearer " + service_token,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as upstream:
            audio = upstream.read(32 * 1024 * 1024 + 1)
            content_type = upstream.headers.get_content_type()
        if not audio or len(audio) > 32 * 1024 * 1024:
            raise ValueError("Локальный TTS вернул пустое или слишком большое аудио.")
        if content_type != "audio/wav":
            raise ValueError("Локальный TTS вернул неожиданный формат аудио.")
        return Response(
            content=audio,
            media_type="audio/wav",
            headers={"Cache-Control": "private, max-age=86400"},
        )
    except urllib.error.HTTPError as error:
        detail = error.read(1000).decode("utf-8", errors="replace")
        logger.warning("Local TTS returned HTTP %s: %s", error.code, detail)
        raise HTTPException(status_code=502, detail="Локальный TTS-сервис отклонил запрос.") from error
    except (urllib.error.URLError, TimeoutError) as error:
        logger.warning("Local TTS connection failed: %s", error)
        raise HTTPException(status_code=504, detail="Локальный TTS-сервис недоступен или не ответил вовремя.") from error
    except ValueError as error:
        logger.exception("Invalid response from local TTS")
        raise HTTPException(status_code=502, detail="Не удалось обработать аудио локального TTS-сервиса.") from error


def _skill_definitions() -> dict[str, dict]:
    skills_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "shared" / "skills.json"
    try:
        payload = json.loads(skills_path.read_text(encoding="utf-8"))
        definitions = payload.get("skills")
        if not isinstance(definitions, list):
            raise ValueError("Поле skills должно быть массивом")
        result = {}
        for definition in definitions:
            skill_id = definition.get("id") if isinstance(definition, dict) else None
            if not isinstance(skill_id, str) or not skill_id.strip() or skill_id in result:
                raise ValueError("Каталог содержит пустой или повторяющийся skill id")
            result[skill_id] = definition
        return result
    except (OSError, ValueError, TypeError) as error:
        logger.exception("Не удалось загрузить каталог навыков")
        raise HTTPException(status_code=500, detail="Не удалось загрузить каталог навыков") from error


def _require_skill_definition(skill_id: str) -> dict:
    definition = _skill_definitions().get(skill_id)
    if definition is None:
        raise HTTPException(status_code=404, detail="Неизвестный навык: " + skill_id)
    return definition


def _skill_award_rule(skill_id: str) -> tuple[dict, int]:
    definition = _require_skill_definition(skill_id)
    rule_ref = definition.get("experience_rule_ref")
    if not isinstance(rule_ref, str) or not rule_ref:
        raise HTTPException(status_code=409, detail="Для этого навыка пока не определено начисление опыта")
    rules_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "rules" / "experience.json"
    try:
        rules = json.loads(rules_path.read_text(encoding="utf-8"))
        rule = (rules.get("skill_award_rules") or {}).get(rule_ref)
        if not isinstance(rule, dict) or rule.get("skill_id") != skill_id:
            raise ValueError("Правило опыта не соответствует каталогу навыков: " + rule_ref)
        amount = int(rule.get("experience_per_action", 0))
        if amount <= 0:
            raise ValueError("Количество опыта должно быть положительным")
        return rule, amount
    except (OSError, ValueError, TypeError) as error:
        logger.exception("Не удалось загрузить правило начисления опыта для %s", skill_id)
        raise HTTPException(status_code=500, detail="Не удалось загрузить правило начисления опыта") from error


def _skill_experience_required(level: int) -> int:
    rules_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "rules" / "experience.json"
    try:
        rules = json.loads(rules_path.read_text(encoding="utf-8"))
        progression = rules["formulas"]["experience_required_for_next_level"]
        raw_value = float(progression["base_xp"]) * (level ** float(progression["exponent"]))
        if progression.get("rounding") == "nearest_integer":
            return math.floor(raw_value + 0.5)
        return math.ceil(raw_value)
    except (OSError, ValueError, KeyError, TypeError) as error:
        logger.exception("Не удалось прочитать правила опыта навыков")
        raise HTTPException(status_code=500, detail="Не удалось загрузить правила опыта навыков") from error


def _skill_bonus_percent(level: int) -> float:
    rules_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "rules" / "experience.json"
    try:
        rules = json.loads(rules_path.read_text(encoding="utf-8"))
        bonus_rule = rules["formulas"]["skill_bonus"]
        bonus = float(bonus_rule["base_coefficient"]) * (level ** float(bonus_rule["exponent"]))
        milestones = rules["formulas"].get("skill_bonus_milestones", {})
        milestone_levels = milestones.get("levels", [])
        bonus += sum(1 for milestone in milestone_levels if level >= int(milestone)) * float(
            milestones.get("bonus_per_milestone_percent", 0)
        )
        return bonus
    except (OSError, ValueError, KeyError, TypeError) as error:
        logger.exception("Не удалось рассчитать бонус навыка")
        raise HTTPException(status_code=500, detail="Не удалось рассчитать бонус навыка") from error


def _skill_power_value(level: int) -> tuple[float, float]:
    attributes_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "shared" / "attributes.json"
    try:
        attributes = json.loads(attributes_path.read_text(encoding="utf-8"))
        power_attribute = next(item for item in attributes["attributes"] if item["id"] == "power")
        base_power = float(power_attribute.get("default_value") or 1)
        bonus = _skill_bonus_percent(level)
        return base_power * (1 + bonus / 100), bonus
    except (OSError, ValueError, KeyError, TypeError, StopIteration) as error:
        logger.exception("Не удалось рассчитать мощность робота")
        raise HTTPException(status_code=500, detail="Не удалось рассчитать мощность робота") from error


def _skill_progress_response(skill_id: str, level: int, current_xp: int):
    required_xp = _skill_experience_required(level)
    response = {
        "skill_id": skill_id,
        "level": level,
        "current_xp": current_xp,
        "required_xp": required_xp,
        "progress_percent": round(current_xp / required_xp * 100, 1) if required_xp else 0,
    }
    if skill_id == "rock_destruction":
        power, bonus = _skill_power_value(level)
        response["power"] = power
        response["power_bonus_percent"] = bonus
    return response



def _character_experience_required(level: int) -> int:
    rules_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "rules" / "experience.json"
    try:
        rules = json.loads(rules_path.read_text(encoding="utf-8"))
        progression = rules["formulas"]["character_experience_required_for_next_level"]
        raw_value = float(progression["base_xp"]) * (level ** float(progression["exponent"]))
        if progression.get("rounding") == "nearest_integer":
            return math.floor(raw_value + 0.5)
        return math.ceil(raw_value)
    except (OSError, ValueError, KeyError, TypeError) as error:
        logger.exception("Не удалось прочитать правила опыта персонажа")
        raise HTTPException(status_code=500, detail="Не удалось загрузить правила опыта персонажа") from error


def _award_unclaimed_achievement_rewards(db: Session, definitions: list, unlocked_ids: set[str]):
    progress = db.get(GameCharacterProgress, 1)
    if progress is None:
        progress = GameCharacterProgress(id=1, level=1, current_xp=0)
        db.add(progress)

    newly_awarded = []
    now = datetime.now(timezone.utc).isoformat()
    for definition in definitions:
        achievement_id = definition.get("id")
        if achievement_id not in unlocked_ids or not achievement_id:
            continue
        reward = definition.get("reward") or {}
        amount = max(0, int(reward.get("xp", 0))) if isinstance(reward, dict) else 0
        if amount <= 0 or db.get(GameAchievementReward, achievement_id) is not None:
            continue

        progress.current_xp += amount
        while progress.current_xp >= _character_experience_required(progress.level):
            progress.current_xp -= _character_experience_required(progress.level)
            progress.level += 1

        db.add(GameAchievementReward(
            achievement_id=achievement_id,
            xp_awarded=amount,
            awarded_at=now,
        ))
        newly_awarded.append({"achievement_id": achievement_id, "xp": amount})

    return progress, newly_awarded


def _character_progress_response(progress: GameCharacterProgress):
    required_xp = _character_experience_required(progress.level)
    return {
        "level": progress.level,
        "current_xp": progress.current_xp,
        "required_xp": required_xp,
        "progress_percent": round(progress.current_xp / required_xp * 100, 1) if required_xp else 0,
    }

def _achievement_definitions():
    path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "achievements" / "achievements.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        definitions = payload.get("achievements", [])
        if not isinstance(definitions, list):
            raise ValueError("Поле achievements должно быть массивом")
        return definitions
    except (OSError, ValueError, TypeError) as error:
        logger.exception("Не удалось загрузить определения достижений")
        raise HTTPException(status_code=500, detail="Не удалось загрузить достижения") from error


@app.get("/api/game/achievements")
def get_game_achievements(db: Session = Depends(get_db)):
    definitions = _achievement_definitions()
    counters = {
        item.event_name: item.total
        for item in db.query(GameAchievementCounter).all()
    }
    unlocked = {
        item.achievement_id: item.unlocked_at
        for item in db.query(GameAchievementUnlock).all()
    }
    progress, newly_awarded = _award_unclaimed_achievement_rewards(
        db, definitions, set(unlocked)
    )
    db.commit()

    awarded = {
        item.achievement_id: item
        for item in db.query(GameAchievementReward).all()
    }
    result = []
    for definition in definitions:
        condition = definition.get("condition") or {}
        event_name = condition.get("event")
        target = max(1, int(condition.get("target", 1)))
        current = counters.get(event_name, 0)
        achievement_id = definition.get("id")
        unlocked_at = unlocked.get(achievement_id)
        reward = definition.get("reward") or {}
        reward_record = awarded.get(achievement_id)
        result.append({
            **definition,
            "progress": min(current, target),
            "progress_target": target,
            "unlocked": unlocked_at is not None,
            "unlocked_at": unlocked_at,
            "reward_xp": int(reward.get("xp", 0)) if isinstance(reward, dict) else 0,
            "reward_awarded": reward_record is not None,
            "reward_awarded_at": reward_record.awarded_at if reward_record else None,
        })
    return {
        "achievements": result,
        "character": _character_progress_response(progress),
    }


@app.get("/api/game/character")
def get_game_character_progress(db: Session = Depends(get_db)):
    progress = db.get(GameCharacterProgress, 1)
    if progress is None:
        progress = GameCharacterProgress(id=1, level=1, current_xp=0)
        db.add(progress)
        db.commit()
        db.refresh(progress)
    return _character_progress_response(progress)


@app.post("/api/game/achievements/events")
def process_game_achievement_event(
    payload: GameAchievementEvent,
    db: Session = Depends(get_db),
):
    definitions = _achievement_definitions()
    matching = [
        item for item in definitions
        if (item.get("condition") or {}).get("event") == payload.event
    ]
    if not matching:
        raise HTTPException(status_code=400, detail="Неизвестное игровое событие")

    counter = db.get(GameAchievementCounter, payload.event)
    if counter is None:
        counter = GameAchievementCounter(event_name=payload.event, total=payload.amount)
        db.add(counter)
    else:
        counter.total += payload.amount

    now = datetime.now(timezone.utc).isoformat()
    newly_unlocked = []
    for definition in matching:
        achievement_id = definition.get("id")
        target = max(1, int((definition.get("condition") or {}).get("target", 1)))
        if counter.total >= target and db.get(GameAchievementUnlock, achievement_id) is None:
            db.add(GameAchievementUnlock(achievement_id=achievement_id, unlocked_at=now))
            newly_unlocked.append(definition)

    db.flush()
    unlocked_ids = {
        item.achievement_id
        for item in db.query(GameAchievementUnlock).all()
    }
    character, newly_awarded = _award_unclaimed_achievement_rewards(
        db, definitions, unlocked_ids
    )
    db.commit()
    return {
        "event": payload.event,
        "total": counter.total,
        "unlocked": newly_unlocked,
        "rewards_awarded": newly_awarded,
        "character": _character_progress_response(character),
    }


def _robot_attribute_values(skill_level_for) -> dict:
    attributes_path = BASE_DIR / "static" / "worlds" / "2d" / "evolution" / "shared" / "attributes.json"
    try:
        definitions = json.loads(attributes_path.read_text(encoding="utf-8"))
        values = {
            item["id"]: item.get("default_value")
            for item in definitions["attributes"]
        }
    except (OSError, ValueError, KeyError, TypeError) as error:
        logger.exception("Не удалось загрузить характеристики робота")
        raise HTTPException(status_code=500, detail="Не удалось загрузить характеристики робота") from error

    for skill_id, definition in _skill_definitions().items():
        targets = definition.get("attribute_bonus_targets") or []
        if not targets:
            continue
        bonus_percent = _skill_bonus_percent(skill_level_for(skill_id))
        for attribute_id in targets:
            base_value = values.get(attribute_id)
            if base_value is None:
                continue
            values[attribute_id] = float(base_value) * (1 + bonus_percent / 100)
    return values


def _validate_bot_actor_id(base_id: str, actor_id: str) -> None:
    prefix = "bot-" + base_id + "-"
    suffix = actor_id[len(prefix):] if actor_id.startswith(prefix) else ""
    if not base_id or not actor_id or not suffix.isdigit():
        raise HTTPException(status_code=400, detail="Некорректный идентификатор бота для этой базы")


@app.get("/api/game/attributes")
def get_game_robot_attributes(db: Session = Depends(get_db)):
    values = _robot_attribute_values(
        lambda skill_id: (db.get(SkillProgress, skill_id).level
                          if db.get(SkillProgress, skill_id) else 1)
    )
    return {"attributes": values}


@app.get("/api/game/bases/{base_id}/actors/{actor_id}/attributes")
def get_game_actor_robot_attributes(base_id: str, actor_id: str, db: Session = Depends(get_db)):
    _validate_bot_actor_id(base_id, actor_id)

    def get_level(skill_id: str) -> int:
        progress = db.get(GameActorSkillProgress, (base_id, actor_id, skill_id))
        return progress.level if progress else 1

    return {"attributes": _robot_attribute_values(get_level)}


@app.get("/api/game/bases/{base_id}/actors/{actor_id}/skills/{skill_id}")
def get_game_actor_skill_progress(base_id: str, actor_id: str, skill_id: str, db: Session = Depends(get_db)):
    _validate_bot_actor_id(base_id, actor_id)
    _require_skill_definition(skill_id)
    skill = db.get(GameActorSkillProgress, (base_id, actor_id, skill_id))
    if skill is None:
        return _skill_progress_response(skill_id, 1, 0)
    return _skill_progress_response(skill_id, skill.level, skill.current_xp)


@app.post("/api/game/bases/{base_id}/actors/{actor_id}/skills/{skill_id}/award")
def award_game_actor_skill_experience(base_id: str, actor_id: str, skill_id: str, db: Session = Depends(get_db)):
    _validate_bot_actor_id(base_id, actor_id)
    _rule, amount = _skill_award_rule(skill_id)
    key = (base_id, actor_id, skill_id)
    skill = db.get(GameActorSkillProgress, key)
    if skill is None:
        skill = GameActorSkillProgress(
            base_id=base_id, actor_id=actor_id, skill_id=skill_id, level=1, current_xp=amount
        )
        db.add(skill)
    else:
        skill.current_xp += amount
    while skill.current_xp >= _skill_experience_required(skill.level):
        skill.current_xp -= _skill_experience_required(skill.level)
        skill.level += 1
    db.commit()
    db.refresh(skill)
    return _skill_progress_response(skill.skill_id, skill.level, skill.current_xp)


@app.get("/api/game/skills/{skill_id}")
def get_game_skill_progress(skill_id: str, db: Session = Depends(get_db)):
    _require_skill_definition(skill_id)
    skill = db.get(SkillProgress, skill_id)
    if skill is None:
        return _skill_progress_response(skill_id, 1, 0)
    return _skill_progress_response(skill_id, skill.level, skill.current_xp)


@app.post("/api/game/skills/{skill_id}/award")
def award_game_skill_experience(skill_id: str, db: Session = Depends(get_db)):
    """Award XP only when the skill catalog links an explicit experience rule."""
    _rule, amount = _skill_award_rule(skill_id)
    skill = db.get(SkillProgress, skill_id)
    if skill is None:
        skill = SkillProgress(skill_id=skill_id, level=1, current_xp=amount)
        db.add(skill)
    else:
        skill.current_xp += amount
    while skill.current_xp >= _skill_experience_required(skill.level):
        skill.current_xp -= _skill_experience_required(skill.level)
        skill.level += 1
    db.commit()
    db.refresh(skill)
    return _skill_progress_response(skill.skill_id, skill.level, skill.current_xp)


@app.put("/api/game/skills/{skill_id}")
def update_game_skill_progress(
    skill_id: str,
    payload: SkillProgressUpdate,
    db: Session = Depends(get_db),
):
    _require_skill_definition(skill_id)
    required_xp = _skill_experience_required(payload.level)
    if payload.current_xp >= required_xp:
        raise HTTPException(
            status_code=422,
            detail=f"Опыт текущего уровня должен быть меньше {required_xp}. Для повышения уровня укажите следующий уровень.",
        )
    skill = db.get(SkillProgress, skill_id)
    if skill is None:
        skill = SkillProgress(skill_id=skill_id, level=payload.level, current_xp=payload.current_xp)
        db.add(skill)
    else:
        skill.level = payload.level
        skill.current_xp = payload.current_xp
    db.commit()
    db.refresh(skill)
    return _skill_progress_response(skill.skill_id, skill.level, skill.current_xp)


logger = logging.getLogger(__name__)


@app.get("/api/subjects")
def list_subjects():
    subjects_dir = SUBJECTS_DIR
    subjects = []
    for curriculum_path in sorted(subjects_dir.glob("*.json")):
        if curriculum_path.name.startswith("_"):
            continue

        try:
            with curriculum_path.open("r", encoding="utf-8") as curriculum_file:
                curriculum = json.load(curriculum_file)
        except json.JSONDecodeError as error:
            logger.exception("Некорректный JSON в файле предмета %s", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=(
                    f"Файл предмета '{curriculum_path.name}' содержит некорректный JSON "
                    f"(строка {error.lineno}, столбец {error.colno})."
                ),
            ) from error
        except (OSError, UnicodeDecodeError) as error:
            logger.exception("Не удалось прочитать файл предмета %s", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=f"Не удалось прочитать файл предмета '{curriculum_path.name}'.",
            ) from error

        if not isinstance(curriculum, dict):
            logger.error("Корень JSON предмета %s должен быть объектом", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=f"Файл предмета '{curriculum_path.name}' должен содержать JSON-объект.",
            )

        if any(
            not isinstance(curriculum.get(field), str) or not curriculum[field].strip()
            for field in ("id", "title")
        ):
            logger.error("В файле предмета %s отсутствует корректное поле id или title", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=f"В файле предмета '{curriculum_path.name}' отсутствует корректное поле id или title.",
            )

        subjects.append({
            "id": curriculum["id"],
            "title": curriculum["title"],
            "description": curriculum.get("description", ""),
            "version": curriculum.get("version", 1),
            "stages": [
                {"id": stage.get("id"), "title": stage.get("title", stage.get("id")), "order": stage.get("order", index)}
                for index, stage in enumerate(curriculum.get("stages", []))
            ],
        })
    return subjects


@app.post("/api/subjects", status_code=201)
def create_subject(payload: SubjectCreate):
    subjects_dir = SUBJECTS_DIR
    subjects_dir.mkdir(parents=True, exist_ok=True)

    existing_titles = set()
    for curriculum_path in subjects_dir.glob("*.json"):
        if curriculum_path.name.startswith("_"):
            continue
        try:
            with curriculum_path.open("r", encoding="utf-8") as curriculum_file:
                existing_titles.add(json.load(curriculum_file).get("title", "").casefold())
        except (OSError, json.JSONDecodeError):
            continue

    if payload.title.casefold() in existing_titles:
        raise HTTPException(status_code=409, detail="Область с таким названием уже существует")

    subject_id = f"subject-{uuid.uuid4().hex[:10]}"
    curriculum = {
        "id": subject_id,
        "title": payload.title,
        "description": payload.description,
        "version": 1,
        "stages": [],
    }
    curriculum_path = subjects_dir / f"{subject_id}.json"
    with curriculum_path.open("x", encoding="utf-8") as curriculum_file:
        json.dump(curriculum, curriculum_file, ensure_ascii=False, indent=2)
        curriculum_file.write("\n")

    return {
        "id": subject_id,
        "title": payload.title,
        "description": payload.description,
        "version": 1,
    }


@app.get("/api/topics", response_model=list[TopicOut])
def list_topics(subject_id: str = "backend", stage: str | None = None, db: Session = Depends(get_db)):
    query = db.query(Topic).filter(Topic.subject_id == subject_id)
    if stage:
        query = query.filter(Topic.stage == stage)
    return query.order_by(Topic.stage, Topic.order, Topic.id).all()


@app.get("/api/topics/{topic_id}", response_model=TopicOut)
def get_topic(topic_id: int, db: Session = Depends(get_db)):
    topic = db.get(Topic, topic_id)
    if not topic:
        raise HTTPException(status_code=404, detail="Тема не найдена")
    return topic


@app.patch("/api/topics/{topic_id}", response_model=TopicOut)
def update_topic(topic_id: int, payload: TopicUpdate, db: Session = Depends(get_db)):
    topic = db.get(Topic, topic_id)
    if not topic:
        raise HTTPException(status_code=404, detail="Тема не найдена")
    previous_status = topic.status
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(topic, key, value)
    if previous_status != "verified" and topic.status == "verified":
        db.add(TopicProgressEvent(
            topic_id=topic.id,
            subject_id=topic.subject_id,
            topic_title=topic.title,
            stage=topic.stage or "",
            event_type="verified",
            occurred_at=datetime.now(timezone.utc).isoformat(),
        ))
    db.commit()
    db.refresh(topic)
    return topic



class DailyReportProcessRequest(BaseModel):
    timezone: str = Field(default="UTC", min_length=1, max_length=100)


@app.post("/api/reports/daily/process")
def process_daily_reports(payload: DailyReportProcessRequest, db: Session = Depends(get_db)):
    """Create missing reports for completed local days and return saved snapshots."""
    try:
        user_timezone = ZoneInfo(payload.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(status_code=400, detail="Некорректный часовой пояс")

    today = datetime.now(user_timezone).date()
    yesterday = today - timedelta(days=1)
    schedule_state = db.get(DailyReportScheduleState, 1)
    if schedule_state is None:
        # First run starts with yesterday; later launches catch up missed days.
        schedule_state = DailyReportScheduleState(
            id=1,
            last_processed_date=(yesterday - timedelta(days=1)).isoformat(),
            timezone=payload.timezone,
        )
        db.add(schedule_state)
        db.flush()

    first_day = date.fromisoformat(schedule_state.last_processed_date) + timedelta(days=1)
    if first_day <= yesterday:
        reviews = db.query(FlashcardReview).order_by(
            FlashcardReview.reviewed_at.asc(), FlashcardReview.id.asc()
        ).all()
        topic_events = db.query(TopicProgressEvent).filter(
            TopicProgressEvent.event_type == "verified"
        ).order_by(TopicProgressEvent.occurred_at.asc(), TopicProgressEvent.id.asc()).all()

        activity_by_day = {}
        for review in reviews:
            try:
                occurred_at = datetime.fromisoformat(review.reviewed_at.replace("Z", "+00:00"))
                if occurred_at.tzinfo is None:
                    occurred_at = occurred_at.replace(tzinfo=timezone.utc)
                local_day = occurred_at.astimezone(user_timezone).date()
            except (TypeError, ValueError):
                continue
            if first_day <= local_day <= yesterday:
                bucket = activity_by_day.setdefault(local_day.isoformat(), {"reviews": [], "topics": []})
                bucket["reviews"].append(review)

        for event in topic_events:
            try:
                occurred_at = datetime.fromisoformat(event.occurred_at.replace("Z", "+00:00"))
                if occurred_at.tzinfo is None:
                    occurred_at = occurred_at.replace(tzinfo=timezone.utc)
                local_day = occurred_at.astimezone(user_timezone).date()
            except (TypeError, ValueError):
                continue
            if first_day <= local_day <= yesterday:
                bucket = activity_by_day.setdefault(local_day.isoformat(), {"reviews": [], "topics": []})
                bucket["topics"].append({
                    "topic_id": event.topic_id,
                    "title": event.topic_title,
                    "subject_id": event.subject_id,
                    "stage": event.stage,
                })

        existing_dates = {
            value for (value,) in db.query(DailyLearningReport.report_date).all()
        }
        for report_date in sorted(activity_by_day):
            if report_date in existing_dates:
                continue
            activity = activity_by_day[report_date]
            final_rating_by_card = {}
            for review in activity["reviews"]:
                final_rating_by_card[review.flashcard_id] = review.rating
            successful = sum(rating != "again" for rating in final_rating_by_card.values())
            forgotten = sum(rating == "again" for rating in final_rating_by_card.values())
            stats = {
                "date": report_date,
                "cards": {
                    "successful": successful,
                    "forgotten": forgotten,
                    "reviewed": len(final_rating_by_card),
                },
                "verified_topics": activity["topics"],
                "activity": bool(final_rating_by_card or activity["topics"]),
            }
            if stats["activity"]:
                db.add(DailyLearningReport(
                    report_date=report_date,
                    created_at=datetime.now(timezone.utc).isoformat(),
                    stats_json=json.dumps(stats, ensure_ascii=False),
                ))

        schedule_state.last_processed_date = yesterday.isoformat()

    schedule_state.timezone = payload.timezone
    db.commit()

    reports = db.query(DailyLearningReport).order_by(
        DailyLearningReport.report_date.asc()
    ).all()
    return [{
        "id": f"daily-learning-report-{report.report_date}",
        "report_date": report.report_date,
        "created_at": report.created_at,
        "stats": json.loads(report.stats_json),
    } for report in reports]


@app.get("/api/stats/daily")
def daily_learning_stats(
    day: date | None = Query(default=None),
    utc_offset_minutes: int = Query(default=0, ge=-840, le=840),
    db: Session = Depends(get_db),
):
    """Return learning outcomes for one user's local calendar day."""
    local_day = day or (datetime.now(timezone.utc) + timedelta(minutes=utc_offset_minutes)).date()
    local_start = datetime.combine(local_day, time.min) - timedelta(minutes=utc_offset_minutes)
    local_end = local_start + timedelta(days=1)
    start_iso = local_start.replace(tzinfo=timezone.utc).isoformat()
    end_iso = local_end.replace(tzinfo=timezone.utc).isoformat()

    reviews = (
        db.query(FlashcardReview)
        .filter(FlashcardReview.reviewed_at >= start_iso, FlashcardReview.reviewed_at < end_iso)
        .order_by(FlashcardReview.reviewed_at.asc(), FlashcardReview.id.asc())
        .all()
    )
    # Count each card once per day, using its final answer for that day.
    final_rating_by_card = {}
    for review in reviews:
        final_rating_by_card[review.flashcard_id] = review.rating

    successful_cards = sum(rating != "again" for rating in final_rating_by_card.values())
    forgotten_cards = sum(rating == "again" for rating in final_rating_by_card.values())

    verified_events = (
        db.query(TopicProgressEvent)
        .filter(
            TopicProgressEvent.occurred_at >= start_iso,
            TopicProgressEvent.occurred_at < end_iso,
            TopicProgressEvent.event_type == "verified",
        )
        .order_by(TopicProgressEvent.occurred_at.asc(), TopicProgressEvent.id.asc())
        .all()
    )
    verified_topics = [
        {
            "topic_id": event.topic_id,
            "title": event.topic_title,
            "subject_id": event.subject_id,
            "stage": event.stage,
        }
        for event in verified_events
    ]
    return {
        "date": local_day.isoformat(),
        "cards": {
            "successful": successful_cards,
            "forgotten": forgotten_cards,
            "reviewed": len(final_rating_by_card),
        },
        "verified_topics": verified_topics,
        "activity": bool(final_rating_by_card or verified_topics),
    }


@app.get("/api/progress")
def progress(subject_id: str = "backend", db: Session = Depends(get_db)):
    topics = db.query(Topic).filter(Topic.subject_id == subject_id).all()
    total = len(topics)
    verified = sum(t.status == "verified" for t in topics)
    active = sum(t.status in ("learning", "practice") for t in topics)
    subjects_dir = SUBJECTS_DIR
    curriculum = {"stages": []}
    for curriculum_path in subjects_dir.glob("*.json"):
        if curriculum_path.name.startswith("_"):
            continue
        candidate = json.loads(curriculum_path.read_text(encoding="utf-8"))
        if candidate.get("id") == subject_id:
            curriculum = candidate
            break
    stages = {}
    for stage_data in sorted(curriculum.get("stages", []), key=lambda item: item.get("order", 0)):
        stage_id = stage_data["id"]
        items = [topic for topic in topics if topic.stage == stage_id]
        stages[stage_id] = {
            "title": stage_data.get("title", stage_id),
            "order": stage_data.get("order", 0),
            "total": len(items),
            "verified": sum(topic.status == "verified" for topic in items),
            "active": sum(topic.status in ("learning", "practice") for topic in items),
        }
    return {
        "total": total,
        "verified": verified,
        "active": active,
        "percent": round(verified / total * 100) if total else 0,
        "stages": stages,
    }
