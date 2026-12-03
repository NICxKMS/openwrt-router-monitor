"""Offline tests for the V2 Telegram configuration boundary."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock

spec=importlib.util.spec_from_file_location("telegram_setup",Path(__file__).resolve().parents[1]/"configure-telegram.py")
setup=importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)

class TelegramSetupTest(unittest.TestCase):
    def test_positive_safe_integer_contract(self):
        for chat in ("1","9007199254740991"):
            self.assertEqual(setup.validate_chat_id(chat),chat)
        for chat in ("0","01","-1","+1","1.0","9007199254740992","10000000000000000","１", "",None,1):
            with self.subTest(chat=chat):
                runner=Mock()
                with self.assertRaisesRegex(RuntimeError,"positive safe integer"):
                    setup.store_secrets("fixture",chat,"fixture",runner=runner)
                runner.assert_not_called()
