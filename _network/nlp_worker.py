"""Persistent stdin/stdout JSON worker for English -> ISL Gloss conversion.

Spawned once by server.js so SpaCy stays warm in RAM (no per-message startup delay).
Protocol:
  Input line:  {"id": 1, "text": "Good morning, my name is [KUNAL]"}
  Output line: {"id": 1, "gloss": "MY NAME GOOD MORNING [KUNAL]"}
"""

from __future__ import annotations

import json
import re
import sys
import spacy

WH_WORDS = {"who", "what", "where", "when", "why", "how", "which"}
TIME_WORDS = {"yesterday", "today", "tomorrow", "tonight", "now", "always"}
BE_VERBS = {"be", "is", "am", "are", "was", "were", "been", "being"}
TIME_NOUNS = {
    "morning", "afternoon", "evening", "night",
    "week", "month", "year", "day", "weekend",
}
POSSESSIVE_GLOSS = {
    "my": "MY", "your": "YOUR", "his": "HIS", "her": "HER",
    "our": "OUR", "their": "THEIR", "its": "ITS",
}
FIXED_PHRASES = {
    "good morning": "GOOD MORNING",
    "good afternoon": "GOOD AFTERNOON",
    "good evening": "GOOD EVENING",
    "good night": "GOOD NIGHT",
    "thank you": "THANK YOU",
    "thanks": "THANK YOU",
}
SEQ_RE = re.compile(
    r"\s*[,.;]?\s*\b(?:and then|after that|afterwards|then)\b\s*,?\s*", re.I
)

nlp = spacy.load("en_core_web_sm")


def protect_placeholders(sentence: str) -> tuple[str, dict[str, str]]:
    placeholders: dict[str, str] = {}

    def repl(match: re.Match) -> str:
        key = f"PLACEHOLDER{len(placeholders)}"
        placeholders[key] = match.group(0)
        return key

    return re.sub(r"\[[^\]]+\]", repl, sentence), placeholders


def protect_fixed_phrases(sentence: str, placeholders: dict[str, str]) -> str:
    for phrase, gloss in FIXED_PHRASES.items():
        def repl(match: re.Match, gloss: str = gloss) -> str:
            key = f"PLACEHOLDER{len(placeholders)}"
            placeholders[key] = gloss
            return key

        sentence = re.sub(r"\b" + re.escape(phrase) + r"\b", repl, sentence, flags=re.I)
    return sentence


def get_noun_phrase(token) -> str:
    compounds = [c.text.upper() for c in token.children if c.dep_ == "compound"]
    adjectives = [c.text.upper() for c in token.children if c.dep_ in ["amod", "acomp"]]
    numbers = [c.text.upper() for c in token.children if c.dep_ == "nummod"]
    possessives = [
        POSSESSIVE_GLOSS.get(c.text.lower(), c.text.upper())
        for c in token.children
        if c.dep_ == "poss"
    ]

    if token.text.upper().startswith("PLACEHOLDER"):
        base_word = token.text.upper()
    elif token.pos_ in ["PRON", "PROPN"]:
        base_word = token.text.upper()
    else:
        base_word = token.lemma_.upper()

    return " ".join(possessives + compounds + [base_word] + adjectives + numbers)


def convert_single(sentence: str) -> str:
    sentence, placeholders = protect_placeholders(sentence)
    sentence = protect_fixed_phrases(sentence, placeholders)
    doc = nlp(sentence.lower())

    interjections: list[str] = []
    time_expressions: list[str] = []
    wh_word: str | None = None
    clauses: dict = {}

    for token in doc:
        if token.lemma_ == "do" and token.dep_ in ["aux", "auxpass"]:
            continue
        if token.pos_ in ["VERB", "AUX"] or token.dep_ == "ROOT":
            is_be = token.lemma_ in BE_VERBS
            if is_be and token.dep_ != "ROOT":
                continue
            clauses[token] = {
                "subject": None,
                "objects": [],
                "secondary_verbs": [],
                "adverbs": [],
                "main_verb": (
                    token.lemma_.upper()
                    if token.pos_ in ["VERB", "AUX"] and not is_be
                    else ""
                ),
                "negation": False,
                "is_continuous": (token.tag_ == "VBG"),
                "maybe_objects": [],
            }

    for token in doc:
        if token.pos_ == "INTJ":
            interjections.append(token.lemma_.upper())
            continue
        if token.text.lower() in WH_WORDS:
            wh_word = token.text.upper()
            continue
        if token.text.lower() in TIME_WORDS:
            time_expressions.append(token.text.upper())
            continue
        if (
            token.lemma_ in TIME_NOUNS
            and token.dep_ not in ["nsubj", "nsubjpass", "dobj", "obj", "attr", "acomp", "ROOT"]
            and token not in clauses
        ):
            mods = [
                c.text.upper()
                for c in token.children
                if c.text.lower() in ("last", "next", "every")
            ]
            time_expressions.extend(mods + [token.lemma_.upper()])
            continue

        if token in clauses:
            continue
        parent = token
        while parent not in clauses:
            if parent == parent.head:
                break
            parent = parent.head

        if parent in clauses:
            if token.dep_ in ["nsubj", "nsubjpass"]:
                clauses[parent]["subject"] = get_noun_phrase(token)
            elif token.dep_ in ["dobj", "obj", "pobj", "attr", "acomp", "dative"]:
                clauses[parent]["objects"].append(get_noun_phrase(token))
            elif token.dep_ == "npadvmod" and token.pos_ in ["NOUN", "PROPN"]:
                clauses[parent]["maybe_objects"].append(get_noun_phrase(token))
            elif token.lemma_ == "do" and token.dep_ in ["aux", "auxpass"]:
                pass
            elif token.pos_ == "AUX" and token.lemma_ not in BE_VERBS:
                clauses[parent]["secondary_verbs"].append(token.lemma_.upper())
            elif token.dep_ == "advmod":
                clauses[parent]["adverbs"].append(token.text.upper())
            elif token.dep_ == "neg":
                clauses[parent]["negation"] = True

    isl_tokens: list[str] = []
    isl_tokens.extend(interjections)
    isl_tokens.extend(time_expressions)
    for verb_token, data in sorted(clauses.items(), key=lambda item: item[0].i):
        if (
            verb_token.pos_ in ["NOUN", "PROPN"]
            and not data["subject"]
            and not data["objects"]
            and not data["main_verb"]
        ):
            isl_tokens.append(get_noun_phrase(verb_token))
            continue
        if data["subject"]:
            isl_tokens.append(data["subject"])
        isl_tokens.extend(data["objects"] or data["maybe_objects"])
        isl_tokens.extend(data["secondary_verbs"])
        if data["main_verb"]:
            isl_tokens.append(data["main_verb"])
        isl_tokens.extend(data["adverbs"])
        if data["is_continuous"]:
            isl_tokens.append("CONTINUE")
        if data["negation"]:
            isl_tokens.append("NOT")
    if wh_word:
        isl_tokens.append(wh_word)

    final_gloss = " ".join(isl_tokens).strip()
    for key, value in placeholders.items():
        final_gloss = final_gloss.replace(key.upper(), value)

    if not final_gloss:
        fallback = " ".join(
            t.lemma_.upper() for t in doc if t.pos_ in ["INTJ", "NOUN", "PROPN", "ADJ"]
        )
        for key, value in placeholders.items():
            fallback = fallback.replace(key.upper(), value)
        return fallback
    return final_gloss


def _find_subject(clause_text: str) -> str | None:
    protected, ph = protect_placeholders(clause_text)
    for t in nlp(protected.lower()):
        if t.dep_ in ("nsubj", "nsubjpass") and t.pos_ in ("PRON", "PROPN", "NOUN"):
            return ph.get(t.text.upper(), t.text)
    return None


def _drop_first(gloss: str, word: str) -> str:
    tokens = gloss.split()
    target = word.upper()
    if target in tokens:
        tokens.remove(target)
    return " ".join(tokens)


def convert_to_isl(sentence: str) -> str:
    sentence = sentence.strip()
    if not sentence:
        return ""
    parts = [p.strip() for p in SEQ_RE.split(sentence) if p.strip()]
    if len(parts) <= 1:
        return convert_single(parts[0] if parts else sentence)

    glosses: list[str] = []
    carried: str | None = None
    for part in parts:
        subj = _find_subject(part)
        text, dropped = part, None
        if subj is None and carried:
            text, dropped = f"{carried} {part}", carried
        g = convert_single(text)
        if dropped:
            g = _drop_first(g, dropped)
        if subj:
            carried = subj
        if g:
            glosses.append(g)
    return " THEN ".join(glosses)


def main() -> None:
    # Signal readiness to Node.js parent
    sys.stdout.write(json.dumps({"ready": True}) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            req_id = req.get("id")
            text = str(req.get("text", ""))
            gloss = convert_to_isl(text)
            sys.stdout.write(json.dumps({"id": req_id, "gloss": gloss}) + "\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": None, "error": str(exc)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
