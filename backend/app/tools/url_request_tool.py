import aiohttp
import asyncio
import ipaddress
import logging
from yarl import URL
from typing import Any, Dict, Optional, ClassVar
from app.tools.base import BaseTool, ToolResult
from app.config.settings import settings

logger = logging.getLogger(__name__)


def _address_allowed(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return not (ip.is_link_local or ip.is_multicast) and (
        settings.ALLOW_PRIVATE_URLS or (ip.is_global and not ip.is_reserved)
    )


class PublicAddressResolver(aiohttp.ThreadedResolver):
    """Check the exact addresses the connector will use."""

    async def resolve(self, *args, **kwargs):
        records = await super().resolve(*args, **kwargs)
        if not records or any(not _address_allowed(record["host"]) for record in records):
            raise OSError("Outbound address is not allowed")
        return records


def is_safe_url(url: str) -> tuple[bool, str]:
    """Validate URL syntax and IP literals, which bypass the DNS resolver."""
    try:
        parsed = URL(url)
        if parsed.scheme not in ("http", "https"):
            return False, "Only HTTP and HTTPS are allowed"
        hostname = parsed.raw_host
        if not hostname:
            return False, "URL has no hostname"
        if parsed.raw_user is not None or parsed.raw_password is not None:
            return False, "Credentials in URLs are not allowed"

        # Block obvious metadata endpoints by name before resolution.
        lower_host = hostname.lower().rstrip(".")
        if lower_host.endswith(".internal") or lower_host == "instance-data":
            return False, "Internal hostname is not allowed"
        if aiohttp.helpers.is_ip_address(hostname) and not _address_allowed(hostname):
            return False, "Outbound address is not allowed"
        return True, ""
    except (TypeError, ValueError, UnicodeError):
        return False, "Invalid URL"


class URLRequestTool(BaseTool):
    """
    URL Request Tool with connection pooling
    
    This tool can make HTTP requests to URLs and retrieve content.
    Useful for fetching data from APIs, web pages, or specific endpoints.
    Uses shared connection pool for better performance.
    """
    
    _shared_session: ClassVar[Optional[aiohttp.ClientSession]] = None
    _session_lock: ClassVar[Optional[asyncio.Lock]] = None

    @classmethod
    def _get_lock(cls) -> asyncio.Lock:
        if cls._session_lock is None:
            cls._session_lock = asyncio.Lock()
        return cls._session_lock
    
    def __init__(self):
        super().__init__(
            name="url_request",
            description="Make GET requests to URLs and retrieve content. Simple tool for fetching data from web pages or APIs."
        )
    
    @classmethod
    async def _get_session(cls) -> aiohttp.ClientSession:
        """Get or create shared aiohttp session with connection pooling"""
        async with cls._get_lock():
            if cls._shared_session is None or cls._shared_session.closed:
                timeout_obj = aiohttp.ClientTimeout(total=30)
                connector = aiohttp.TCPConnector(
                    limit=100,
                    limit_per_host=10,
                    keepalive_timeout=30,
                    enable_cleanup_closed=True,
                    resolver=PublicAddressResolver(),
                )
                
                headers = {
                    "User-Agent": "MCPPro-Agent/1.0"
                }
                
                cls._shared_session = aiohttp.ClientSession(
                    timeout=timeout_obj,
                    headers=headers,
                    connector=connector,
                    trust_env=False,
                    cookie_jar=aiohttp.DummyCookieJar(),
                )
                logger.info("Created shared HTTP session with connection pooling")
            
            return cls._shared_session
    
    @classmethod
    async def cleanup_session(cls):
        """Cleanup shared session (call this on app shutdown)"""
        async with cls._get_lock():
            if cls._shared_session and not cls._shared_session.closed:
                await cls._shared_session.close()
                cls._shared_session = None
                logger.info("Cleaned up shared HTTP session")
    
    @property
    def parameters_schema(self) -> Dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "url": {
                    "type": "string",
                    "description": "The URL to make a request to"
                }
            },
            "required": ["url"]
        }
    
    async def execute(self, **kwargs) -> ToolResult:
        """
        Execute HTTP request using shared session pool
        
        Args:
            url: URL to request
        
        Returns:
            ToolResult with response content
        """
        try:
            url = kwargs.get("url")
            
            if not url:
                return ToolResult(
                    success=False,
                    error="url parameter is required"
                )

            session = await self._get_session()
            
            max_redirects = 3
            current_url = url
            response = None
            for _ in range(max_redirects + 1):
                safe, reason = is_safe_url(current_url)
                if not safe:
                    return ToolResult(success=False, error=f"Blocked redirect URL: {reason}")
                
                resp = await session.get(current_url, allow_redirects=False)
                if resp.status in (301, 302, 303, 307, 308):
                    location = resp.headers.get("Location")
                    resp.release()
                    if not location:
                        break
                    from urllib.parse import urljoin
                    current_url = urljoin(current_url, location)
                    continue
                response = resp
                break

            if response is None:
                return ToolResult(success=False, error="Failed to fetch URL")

            async with response:
                content_type = response.headers.get("content-type", "").lower()
                
                MAX_BYTES = 5 * 1024 * 1024  # 5MB cap
                chunks = []
                bytes_read = 0
                async for chunk in response.content.iter_chunked(65536):
                    bytes_read += len(chunk)
                    if bytes_read > MAX_BYTES:
                        return ToolResult(success=False, error="Response exceeded maximum allowed size (5MB)")
                    chunks.append(chunk)
                content_bytes = b"".join(chunks)

                if "application/json" in content_type:
                    import json
                    content = json.loads(content_bytes.decode('utf-8', errors='replace'))
                elif "text/" in content_type or "application/xml" in content_type:
                    content = content_bytes.decode('utf-8', errors='replace')
                else:
                    try:
                        content = content_bytes.decode('utf-8')
                    except UnicodeDecodeError:
                        import base64
                        content = base64.b64encode(content_bytes).decode('utf-8')
                
                if 200 <= response.status < 300:
                    return ToolResult(
                        success=True,
                        result=content
                    )
                else:
                    return ToolResult(
                        success=False,
                        error=f"HTTP {response.status}: {response.reason}"
                    )
                    
        except asyncio.TimeoutError:
            return ToolResult(
                success=False,
                error="Request timed out after 30 seconds"
            )
        except aiohttp.ClientError as e:
            return ToolResult(
                success=False,
                error=f"HTTP client error: {str(e)}"
            )
        except Exception as e:
            return ToolResult(
                success=False,
                error=f"URL request failed: {str(e)}"
            )
