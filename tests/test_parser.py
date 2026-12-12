"""Real MarkItDown conversions with mocked Ollama vision (no paid requests)."""
import io
import os
import sys
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from parse_document import main
from openai import OpenAI


class ParserTests(unittest.TestCase):
    def convert(self, extension, data, vision_error=False):
        client = OpenAI(api_key="test", base_url="https://ollama.com/v1")
        response = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="Visible chart: revenue 42"))])
        with patch.object(client.chat.completions, "create", side_effect=RuntimeError("vision unavailable") if vision_error else None, return_value=response) as create:
            with patch("openai.OpenAI", return_value=client), patch.dict(os.environ, {"OLLAMA_API_KEY": "test", "OLLAMA_MODEL": "same-model"}), patch.object(sys, "argv", ["parse_document.py", extension]), patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(data))):
                output = io.StringIO()
                with redirect_stdout(output):
                    main()
                for call in create.call_args_list:
                    self.assertEqual(call.kwargs["model"], "same-model")
                return output.getvalue(), create.call_count

    def test_text_and_office(self):
        from docx import Document
        from openpyxl import Workbook
        from pptx import Presentation
        samples = [(".txt", b"Hello document"), (".csv", b"Name,Value\nRevenue,42")]
        doc = Document()
        doc.add_paragraph("Office paragraph")
        buffer = io.BytesIO()
        doc.save(buffer)
        samples.append((".docx", buffer.getvalue()))
        book = Workbook()
        book.active.append(["Revenue", 42])
        buffer = io.BytesIO()
        book.save(buffer)
        samples.append((".xlsx", buffer.getvalue()))
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[0])
        slide.shapes.title.text = "Slide title"
        buffer = io.BytesIO()
        deck.save(buffer)
        samples.append((".pptx", buffer.getvalue()))
        for extension, data in samples:
            with self.subTest(extension=extension):
                output, _ = self.convert(extension, data)
                self.assertIn('"text":', output)

    def test_image_and_scanned_pdf_use_same_model(self):
        from PIL import Image
        import pymupdf
        buffer = io.BytesIO()
        Image.new("RGB", (100, 100), "white").save(buffer, format="PNG")
        image = buffer.getvalue()
        pdf = pymupdf.open()
        page = pdf.new_page(width=100, height=100)
        page.insert_image(page.rect, stream=image)
        for extension, data in [(".png", image), (".pdf", pdf.tobytes())]:
            with self.subTest(extension=extension):
                output, calls = self.convert(extension, data)
                self.assertGreater(calls, 0)
                self.assertIn("Visible chart", output)
        with self.assertRaisesRegex(ValueError, "Image reasoning/OCR failed"):
            self.convert(".pdf", pdf.tobytes(), vision_error=True)
        pdf.close()


if __name__ == "__main__":
    unittest.main()
