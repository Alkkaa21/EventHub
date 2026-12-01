from rest_framework import permissions


class IsEventCreator(permissions.BasePermission):
    """
    Object-level permission to only allow creators of an event to manage it.
    """

    def has_object_permission(self, request, view, obj):
        return obj.creator == request.user
