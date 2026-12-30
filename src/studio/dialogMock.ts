// jsdom has no native dialogs. The production Chrome tests exercise modal focus and Escape.
HTMLDialogElement.prototype.showModal = function () { this.open = true }
HTMLDialogElement.prototype.close = function () { this.open = false }
