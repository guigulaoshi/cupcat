"""逐字听写脚本的规矩：一个字配一对时间，对不上就报错；没装时说清怎么装。不用装 FunASR。"""
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import listen_words


class ListenWords(unittest.TestCase):
    def test_each_word_gets_its_time(self):
        got = listen_words.words_of([{'text': '你 好 ok', 'timestamp': [[0, 100], [100, 250], [300, 500]]}, {'text': '', 'timestamp': []}])
        self.assertEqual(got, [{'from': 0, 'to': 100, 'text': '你'}, {'from': 100, 'to': 250, 'text': '好'}, {'from': 300, 'to': 500, 'text': 'ok'}])

    def test_mismatch_is_refused(self):
        with self.assertRaises(SystemExit):
            listen_words.words_of([{'text': '你 好', 'timestamp': [[0, 100]]}])

    def test_missing_install_says_how(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(listen_words, 'MODELS', Path(d)), mock.patch.object(listen_words, 'VENV_PY', Path(d, 'python')):
            with self.assertRaises(SystemExit) as e:
                listen_words.check()
            self.assertIn('--setup', str(e.exception))

    def test_finds_model_in_either_layout(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(listen_words, 'MODELS', Path(d)):
            self.assertIsNone(listen_words.model_dir('m'))
            at = Path(d, 'models', 'iic--m', 'snapshots', 'master')
            at.mkdir(parents=True)
            (at / 'model.pt').write_bytes(b'x')
            self.assertEqual(listen_words.model_dir('m'), at)


if __name__ == '__main__':
    unittest.main()
