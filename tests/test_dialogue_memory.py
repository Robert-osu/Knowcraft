import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.dialogue_scheduler import (
    DialogueTurn,
    DialogueTurnPayload,
    restore_dialogue_memory,
    store_dialogue_turn,
)


class DialogueMemoryPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.Session()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_turns_survive_restore_and_keep_dialogue_order(self):
        session_id = "browser-session-123456"
        store_dialogue_turn(DialogueTurnPayload(
            session_id=session_id, turn_id="turn-user-0001",
            role="user", text="Я перенёс сервер на другой компьютер.",
        ), self.db)
        store_dialogue_turn(DialogueTurnPayload(
            session_id=session_id, turn_id="turn-assistant-001",
            role="assistant", text="Поняла. Это может повлиять на окружение.",
        ), self.db)

        result = restore_dialogue_memory(session_id, self.db)

        self.assertEqual([turn["role"] for turn in result["turns"]], ["user", "assistant"])
        self.assertEqual(result["turns"][0]["text"], "Я перенёс сервер на другой компьютер.")

    def test_same_turn_id_is_idempotent(self):
        payload = DialogueTurnPayload(
            session_id="browser-session-123456", turn_id="turn-duplicate-001",
            role="user", text="Первоначальная реплика.",
        )
        store_dialogue_turn(payload, self.db)
        duplicate = store_dialogue_turn(payload, self.db)

        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(self.db.query(DialogueTurn).count(), 1)

    def test_sessions_are_isolated(self):
        store_dialogue_turn(DialogueTurnPayload(
            session_id="browser-session-aaaaaa", turn_id="turn-session-a",
            role="user", text="Сообщение первого сеанса.",
        ), self.db)
        store_dialogue_turn(DialogueTurnPayload(
            session_id="browser-session-bbbbbb", turn_id="turn-session-b",
            role="user", text="Сообщение второго сеанса.",
        ), self.db)

        first = restore_dialogue_memory("browser-session-aaaaaa", self.db)
        second = restore_dialogue_memory("browser-session-bbbbbb", self.db)

        self.assertEqual([turn["text"] for turn in first["turns"]], ["Сообщение первого сеанса."])
        self.assertEqual([turn["text"] for turn in second["turns"]], ["Сообщение второго сеанса."])


if __name__ == "__main__":
    unittest.main()
