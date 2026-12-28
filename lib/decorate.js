'use strict'

const {
  kReply,
  kRequest,
  kState,
  kHasBeenDecorated,
  kPrototypeDecorators
} = require('./symbols.js')

const {
  FST_ERR_DEC_ALREADY_PRESENT,
  FST_ERR_DEC_MISSING_DEPENDENCY,
  FST_ERR_DEC_AFTER_START,
  FST_ERR_DEC_REFERENCE_TYPE,
  FST_ERR_DEC_DEPENDENCY_INVALID_TYPE,
  FST_ERR_DEC_UNDECLARED
} = require('./errors')

function decorate (instance, name, fn, dependencies) {
  if (Object.hasOwn(instance, name)) {
    throw new FST_ERR_DEC_ALREADY_PRESENT(name)
  }

  checkDependencies(instance, name, dependencies)

  if (fn && (typeof fn.getter === 'function' || typeof fn.setter === 'function')) {
    Object.defineProperty(instance, name, {
      get: fn.getter,
      set: fn.setter
    })
  } else {
    instance[name] = fn
  }
}

function getInstanceDecorator (name) {
  if (!checkExistence(this, name)) {
    throw new FST_ERR_DEC_UNDECLARED(name, 'instance')
  }

  const decorator = this[name]
  if (typeof decorator === 'function') {
    return decorator.bind(this)
  }

  return decorator
}

function decorateConstructor (konstructor, name, fn, dependencies) {
  const instance = konstructor.prototype
  if (Object.hasOwn(instance, name) || hasOwnKey(konstructor, name) || hasInstanceProperty(konstructor, name)) {
    throw new FST_ERR_DEC_ALREADY_PRESENT(name)
  }

  konstructor[kHasBeenDecorated] = true
  checkDependencies(konstructor, name, dependencies)

  // The decorator may redefine one of an outer encapsulation context: drop
  // the value inherited from it, which would otherwise be assigned to each
  // instance and shadow the new decorator.
  removeKey(konstructor, name)

  if (fn && (typeof fn.getter === 'function' || typeof fn.setter === 'function')) {
    Object.defineProperty(instance, name, {
      get: fn.getter,
      set: fn.setter
    })
    addPrototypeDecorator(konstructor, name, true)
  } else if (hasOuterAccessorDecorator(konstructor, name)) {
    // Assigning would call the setter of the outer decorator, or throw if it
    // is a getter without one: define the new decorator over it instead.
    Object.defineProperty(instance, name, {
      value: fn,
      writable: true,
      enumerable: true,
      configurable: true
    })
    addPrototypeDecorator(konstructor, name, false)
  } else if (typeof fn === 'function') {
    instance[name] = fn
    addPrototypeDecorator(konstructor, name, false)
  } else {
    konstructor.props.push({ key: name, value: fn })
  }
}

function checkReferenceType (name, fn) {
  if (typeof fn === 'object' && fn && !(typeof fn.getter === 'function' || typeof fn.setter === 'function')) {
    throw new FST_ERR_DEC_REFERENCE_TYPE(name, typeof fn)
  }
}

function decorateFastify (name, fn, dependencies) {
  assertNotStarted(this, name)
  decorate(this, name, fn, dependencies)
  return this
}

function checkExistence (instance, name) {
  if (name) {
    return name in instance || (instance.prototype && name in instance.prototype) || hasKey(instance, name)
  }

  return instance in this
}

function hasKey (fn, name) {
  return fn.props ? fn.props.some(p => p.key === name) : false
}

// Whether name was decorated in this encapsulation context, and not inherited
// from the outer one: the props of a child constructor start as a copy of the
// props of its parent.
function hasOwnKey (konstructor, name) {
  const parentProps = konstructor.parent?.props
  return konstructor.props.some(p => p.key === name && !(parentProps?.includes(p)))
}

function removeKey (konstructor, name) {
  const props = konstructor.props
  for (let i = props.length - 1; i >= 0; i--) {
    if (props[i].key === name) props.splice(i, 1)
  }
}

// Function and accessor decorators live on the prototype; their names are
// recorded, with whether they are accessors, to tell them apart from the
// built-in properties found there.
function addPrototypeDecorator (konstructor, name, isAccessor) {
  if (!Object.hasOwn(konstructor, kPrototypeDecorators)) {
    konstructor[kPrototypeDecorators] = new Map()
  }
  konstructor[kPrototypeDecorators].set(name, isAccessor)
}

// Whether the closest outer definition of name is an accessor decorator,
// which an assignment to each instance would go through.
function hasOuterAccessorDecorator (konstructor, name) {
  for (let k = konstructor.parent; k; k = k.parent) {
    if (Object.hasOwn(k, kPrototypeDecorators) && k[kPrototypeDecorators].has(name)) {
      return k[kPrototypeDecorators].get(name)
    }
  }
  return false
}

function hasInstanceProperty (konstructor, name) {
  let k = konstructor
  while (k) {
    if (k.instanceProperties && k.instanceProperties.has(name)) return true
    k = k.parent
  }
  return false
}

function checkRequestExistence (name) {
  if (name && hasKey(this[kRequest], name)) return true
  if (name && hasInstanceProperty(this[kRequest], name)) return true
  return checkExistence(this[kRequest].prototype, name)
}

function checkReplyExistence (name) {
  if (name && hasKey(this[kReply], name)) return true
  if (name && hasInstanceProperty(this[kReply], name)) return true
  return checkExistence(this[kReply].prototype, name)
}

function checkDependencies (instance, name, deps) {
  if (deps === undefined || deps === null) {
    return
  }

  if (!Array.isArray(deps)) {
    throw new FST_ERR_DEC_DEPENDENCY_INVALID_TYPE(name)
  }

  for (let i = 0; i !== deps.length; ++i) {
    if (!checkExistence(instance, deps[i]) && !hasInstanceProperty(instance, deps[i])) {
      throw new FST_ERR_DEC_MISSING_DEPENDENCY(deps[i])
    }
  }
}

function decorateReply (name, fn, dependencies) {
  assertNotStarted(this, name)
  checkReferenceType(name, fn)
  decorateConstructor(this[kReply], name, fn, dependencies)
  return this
}

function decorateRequest (name, fn, dependencies) {
  assertNotStarted(this, name)
  checkReferenceType(name, fn)
  decorateConstructor(this[kRequest], name, fn, dependencies)
  return this
}

function assertNotStarted (instance, name) {
  if (instance[kState].started) {
    throw new FST_ERR_DEC_AFTER_START(name)
  }
}

module.exports = {
  add: decorateFastify,
  exist: checkExistence,
  existRequest: checkRequestExistence,
  existReply: checkReplyExistence,
  dependencies: checkDependencies,
  decorateReply,
  decorateRequest,
  getInstanceDecorator,
  hasKey
}
