from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException


class ApiError(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        fields: dict[str, str] | None = None,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.fields = fields
        self.details = details
        self.headers = headers


def error_response(error: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=error.status,
        content={
            "code": error.code,
            "message": error.message,
            "data": {"fields": error.fields} if error.fields else error.details,
        },
        headers=error.headers,
    )


def unauthorized(
    message: str = "登录已过期，请重新登录",
    *,
    missing: bool = False,
    fields: dict[str, str] | None = None,
) -> ApiError:
    return ApiError(
        401,
        "AUTH_REQUIRED" if missing else "AUTH_INVALID",
        message,
        fields=fields,
        headers={"WWW-Authenticate": "Bearer"},
    )


def forbidden(message: str = "当前操作无权限") -> ApiError:
    return ApiError(403, "FORBIDDEN", message)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def api_error(_request: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc)

    @app.exception_handler(RequestValidationError)
    async def validation_error(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        fields: dict[str, str] = {}
        for detail in exc.errors():
            location = detail["loc"]
            field = str(location[-1]) if len(location) == 2 else "body"
            fields.setdefault(field, validation_message(field, detail))
        return error_response(
            ApiError(422, "VALIDATION_ERROR", "请求参数不合法", fields=fields)
        )

    @app.exception_handler(HTTPException)
    async def http_error(_request: Request, exc: HTTPException) -> JSONResponse:
        code, message = {
            404: ("NOT_FOUND", "请求的资源不存在"),
            405: ("BAD_REQUEST", "请求方法不受支持"),
        }.get(exc.status_code, ("BAD_REQUEST", "请求无法处理"))
        return error_response(
            ApiError(exc.status_code, code, message, headers=exc.headers)
        )

    @app.exception_handler(500)
    async def unexpected_error(_request: Request, _exc: Exception) -> JSONResponse:
        return error_response(
            ApiError(500, "INTERNAL_ERROR", "服务暂时不可用，请稍后重试")
        )


def validation_message(field: str, detail: dict[str, Any]) -> str:
    if detail["type"] in {"auth_required", "auth_format"}:
        return detail["msg"]
    required = {
        "username": "请输入用户名",
        "email": "请输入邮箱",
        "password": "请输入密码",
        "confirm_password": "请再次输入密码",
        "account": "请输入用户名或邮箱",
        "old_password": "请输入当前密码",
        "new_password": "请输入新密码",
        "store_id": "请选择店铺",
    }
    if detail["type"] == "missing":
        return required.get(field, "请填写必填项")
    if field == "store_id":
        return "店铺编号不合法"
    return "字段格式不合法"
