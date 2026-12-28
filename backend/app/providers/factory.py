from app.providers.base import BaseLLMProvider
from app.config.settings import Settings

class LLMProviderFactory:
    @staticmethod
    def create_provider(provider_type: str, settings: Settings) -> BaseLLMProvider:
        kind = provider_type.lower()
        if kind == "openai":
            if not settings.OPENAI_API_KEY:
                raise ValueError("OPENAI_API_KEY not configured")
            from app.providers.openai_provider import OpenAIProvider
            return OpenAIProvider(
                api_key=settings.OPENAI_API_KEY,
                model=settings.OPENAI_MODEL,
            )

        elif kind == "gemini":
            if not settings.GEMINI_API_KEY:
                raise ValueError("GEMINI_API_KEY not configured")
            from app.providers.gemini_provider import GeminiProvider
            return GeminiProvider(
                api_key=settings.GEMINI_API_KEY,
                model=settings.GEMINI_MODEL
            )

        elif kind in ("anthropic", "claude"):
            if not settings.ANTHROPIC_API_KEY:
                raise ValueError("ANTHROPIC_API_KEY not configured")
            from app.providers.anthropic_provider import AnthropicProvider
            return AnthropicProvider(
                api_key=settings.ANTHROPIC_API_KEY,
                model=settings.ANTHROPIC_MODEL
            )

        elif kind == "groq":
            if not settings.GROQ_API_KEY:
                raise ValueError("GROQ_API_KEY not configured")
            from app.providers.groq_provider import GroqProvider
            return GroqProvider(
                api_key=settings.GROQ_API_KEY,
                model=settings.GROQ_MODEL
            )

        elif kind == "cerebras":
            if not settings.CEREBRAS_API_KEY:
                raise ValueError("CEREBRAS_API_KEY not configured")
            from app.providers.cerebras_provider import CerebrasProvider
            return CerebrasProvider(
                api_key=settings.CEREBRAS_API_KEY,
                model=settings.CEREBRAS_MODEL
            )

        elif kind == "openrouter":
            if not settings.OPENROUTER_API_KEY:
                raise ValueError("OPENROUTER_API_KEY not configured")
            from app.providers.openrouter_provider import OpenRouterProvider
            return OpenRouterProvider(
                api_key=settings.OPENROUTER_API_KEY,
                model=settings.OPENROUTER_MODEL
            )

        elif kind == "lmstudio":
            from app.providers.lmstudio_provider import LMStudioProvider
            return LMStudioProvider(
                api_key=settings.LMSTUDIO_API_KEY,
                model=settings.LMSTUDIO_MODEL,
                base_url=settings.LMSTUDIO_BASE_URL
            )
        else:
            raise ValueError(f"Unsupported LLM provider: {provider_type}")
    
    @staticmethod
    def get_available_providers() -> list[str]:
        return ["openai", "gemini", "anthropic", "groq", "cerebras", "openrouter", "lmstudio"]